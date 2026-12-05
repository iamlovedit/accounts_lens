using AccountsLens.Application.Validation;
using AccountsLens.Contracts.Vault;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using FluentValidation;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.DependencyInjection;
using AccountsLens.Application.Api;
using AccountsLens.Application.Extensions;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Application.Tests.Support;

namespace AccountsLens.Application.Tests;

public class RequestValidationTests
{
    [Fact]
    public void CreateAndUpdateRejectTheSameInvalidWebsiteFieldsButAllowPartialUpdates()
    {
        var create = new CreateVaultAccountValidator();
        var update = new UpdateVaultAccountValidator();
        var invalid = new CreateVaultAccount("Bad Provider", new string('x', 121), "\n", Note: "\0");
        var changes = new UpdateVaultAccount(1, invalid.Provider, invalid.DisplayName, invalid.LoginName, Note: invalid.Note);
        var errors = create.Validate(invalid).Errors;
        Assert.Equal(new[] { "DisplayName", "LoginName", "Note", "Provider" },
            errors.Select(error => error.PropertyName).Order());
        Assert.Equal(errors.Select(error => (error.PropertyName, error.ErrorMessage)).Order(),
            update.Validate(changes).Errors.Select(error => (error.PropertyName, error.ErrorMessage)).Order());
        Assert.True(update.Validate(new UpdateVaultAccount(1, IsStarred: true)).IsValid);
        Assert.False(create.Validate(new CreateVaultAccount(null, "Name", null)).IsValid);
    }

    [Theory]
    [InlineData("not-an-email", "", "email", "password")]
    [InlineData(null, null, "email", "password")]
    [InlineData("admin@example.com", "", "password", null)]
    [InlineData("", "secret-value", "email", null)]
    [InlineData("a\r\nb@example.com", "secret-value", "email", null)]
    public async Task InvalidLoginReturnsFieldErrorsWithoutExecutingAuthentication(
        string? email, string? password, string field, string? secondField)
    {
        await using var app = await AuthTestHost.CreateAsync(seedUser: false);
        using var client = app.GetTestClient();
        client.DefaultRequestHeaders.Add("Origin", AuthTestHost.TrustedOrigin);

        using var response = await client.PostAsJsonAsync("/api/v1/auth/login", new { email, password });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var body = await response.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(body);
        var envelope = document.RootElement;
        Assert.False(envelope.GetProperty("succeed").GetBoolean());
        Assert.Equal("INVALID_REQUEST", envelope.GetProperty("code").GetString());
        Assert.False(string.IsNullOrWhiteSpace(envelope.GetProperty("traceId").GetString()));
        var errors = envelope.GetProperty("details").GetProperty("errors");
        Assert.NotEmpty(errors.GetProperty(field).EnumerateArray());
        if (secondField is not null)
        {
            Assert.NotEmpty(errors.GetProperty(secondField).EnumerateArray());
        }
        Assert.False(response.Headers.Contains("Set-Cookie"));
        Assert.DoesNotContain("secret-value", body);
        Assert.DoesNotContain("not-an-email", body);
        await using var scope = app.Services.CreateAsyncScope();
        var events = scope.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        Assert.Empty(await events.ListAsync());
    }

    [Theory]
    [InlineData("{bad-json")]
    [InlineData("null")]
    [InlineData("")]
    [InlineData("{\"email\":42,\"password\":\"secret-value\"}")]
    public async Task InvalidRequestBodyReturnsSafeErrorEnvelope(string body)
    {
        await using var app = await AuthTestHost.CreateAsync(seedUser: false);
        using var client = app.GetTestClient();
        client.DefaultRequestHeaders.Add("Origin", AuthTestHost.TrustedOrigin);

        using var response = await client.PostAsync("/api/v1/auth/login",
            new StringContent(body, Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var responseBody = await response.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(responseBody);
        Assert.Equal("INVALID_REQUEST", document.RootElement.GetProperty("code").GetString());
        Assert.False(string.IsNullOrWhiteSpace(document.RootElement.GetProperty("traceId").GetString()));
        Assert.DoesNotContain("secret-value", responseBody);
    }

    [Theory]
    [InlineData("Development")]
    [InlineData("Production")]
    public async Task ReusableFilterSupportsScopedAsyncRulesAndNestedFieldPaths(string environment)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = environment });
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddApplicationValidation();
        builder.Services.AddScoped<IValidator<ProbeRequest>, AsyncProbeValidator>();
        await using var app = builder.Build();
        app.UseMiddleware<ApiExceptionMiddleware>();
        app.MapPost("/api/v1/probe", (ProbeRequest request) => ApiResults.Ok(request))
            .WithRequestValidation<ProbeRequest>();
        await app.StartAsync();
        using var client = app.GetTestClient();

        using var invalid = await client.PostAsJsonAsync("/api/v1/probe", new { value = "secret-value" });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var body = JsonDocument.Parse(await invalid.Content.ReadAsStringAsync());
        Assert.NotEmpty(body.RootElement.GetProperty("details").GetProperty("errors")
            .GetProperty("items[0].email").EnumerateArray());
        Assert.DoesNotContain("secret-value", body.RootElement.GetRawText());

        using var valid = await client.PostAsJsonAsync("/api/v1/probe", new { value = "allowed" });
        Assert.Equal(HttpStatusCode.OK, valid.StatusCode);
        using var malformed = await client.PostAsync("/api/v1/probe",
            new StringContent("{bad-json", Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
        using var malformedBody = JsonDocument.Parse(await malformed.Content.ReadAsStringAsync());
        Assert.Equal("INVALID_REQUEST", malformedBody.RootElement.GetProperty("code").GetString());
        using var unsupported = await client.PostAsync("/api/v1/probe", new StringContent("plain text"));
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, unsupported.StatusCode);
        using var unsupportedBody = JsonDocument.Parse(await unsupported.Content.ReadAsStringAsync());
        Assert.Equal("INVALID_REQUEST", unsupportedBody.RootElement.GetProperty("code").GetString());
    }

    public sealed record ProbeRequest(string Value);

    public sealed class AsyncProbeValidator : AbstractValidator<ProbeRequest>
    {
        public AsyncProbeValidator()
        {
            RuleFor(request => request.Value).MustAsync(async (value, cancellationToken) =>
            {
                await Task.Yield();
                cancellationToken.ThrowIfCancellationRequested();
                return value == "allowed";
            }).OverridePropertyName("Items[0].Email").WithMessage("输入无效");
        }
    }
}
