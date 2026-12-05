using AccountsLens.Application.Services;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using AccountsLens.Application.Api;

namespace AccountsLens.Application.Tests;

public class ApiExceptionMiddlewareTests
{
    [Fact]
    public Task UnmappedBusinessFailureDoesNotExposeItsMessage() =>
        AssertEnvelopeAsync(new BusinessException((AccountsLens.Contracts.ErrorCode)int.MaxValue, "private"),
            HttpStatusCode.InternalServerError, "INTERNAL_ERROR");

    [Theory]
    [InlineData(PostgresErrorCodes.UniqueViolation, "DATA_CONFLICT")]
    [InlineData(PostgresErrorCodes.ForeignKeyViolation, "REFERENCE_CONFLICT")]
    public async Task PersistenceConstraintFailuresReturnSafeConflict(string sqlState, string code)
    {
        var exception = new DbUpdateException("private SQL", new PostgresException(
            "private database detail", "ERROR", "ERROR", sqlState));
        await AssertEnvelopeAsync(exception, HttpStatusCode.Conflict, code);
    }

    [Fact]
    public async Task OptimisticConcurrencyFailureReturnsConflict()
    {
        await AssertEnvelopeAsync(new DbUpdateConcurrencyException("private database detail"),
            HttpStatusCode.Conflict, "CONCURRENCY_CONFLICT");
    }

    [Theory]
    [InlineData(PostgresErrorCodes.CheckViolation)]
    [InlineData(PostgresErrorCodes.ConnectionFailure)]
    public async Task UnclassifiedPersistenceFailuresRemainInternalErrors(string sqlState)
    {
        await AssertEnvelopeAsync(new DbUpdateException("private SQL", new PostgresException(
            "private database detail", "ERROR", "ERROR", sqlState)),
            HttpStatusCode.InternalServerError, "INTERNAL_ERROR");
    }

    [Fact]
    public async Task ServerCancellationWithoutClientAbortRemainsInternalError()
    {
        await AssertEnvelopeAsync(new OperationCanceledException("private operation"),
            HttpStatusCode.InternalServerError, "INTERNAL_ERROR");
    }

    [Fact]
    public async Task ClientAbortDoesNotWriteServerErrorResponse()
    {
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        var context = CreateContext();
        context.RequestAborted = cancellation.Token;
        var middleware = CreateMiddleware(new OperationCanceledException(cancellation.Token));

        await middleware.InvokeAsync(context);

        Assert.Equal(499, context.Response.StatusCode);
        Assert.Equal(0, context.Response.Body.Length);
    }

    [Fact]
    public async Task FailureAfterResponseStartedPropagatesWithoutAppendingEnvelope()
    {
        var context = CreateContext();
        context.Features.Set<IHttpResponseFeature>(new StartedResponseFeature());
        var exception = new ApiException(HttpStatusCode.Conflict, AccountsLens.Contracts.ErrorCode.InvalidRequest,
            "private detail");

        var actual = await Assert.ThrowsAsync<ApiException>(() => CreateMiddleware(exception).InvokeAsync(context));

        Assert.Same(exception, actual);
        Assert.Equal(0, context.Response.Body.Length);
    }

    private static async Task AssertEnvelopeAsync(Exception exception, HttpStatusCode status, string code)
    {
        var context = CreateContext();
        await CreateMiddleware(exception).InvokeAsync(context);
        Assert.Equal((int)status, context.Response.StatusCode);
        context.Response.Body.Position = 0;
        using var document = await JsonDocument.ParseAsync(context.Response.Body);
        Assert.False(document.RootElement.GetProperty("succeed").GetBoolean());
        Assert.Equal(code, document.RootElement.GetProperty("code").GetString());
        Assert.Equal("test-trace", document.RootElement.GetProperty("traceId").GetString());
        Assert.DoesNotContain("private", document.RootElement.GetRawText());
    }

    private static DefaultHttpContext CreateContext() => new()
    {
        TraceIdentifier = "test-trace",
        Response = { Body = new MemoryStream() }
    };

    private static ApiExceptionMiddleware CreateMiddleware(Exception exception) => new(
        _ => Task.FromException(exception), NullLogger<ApiExceptionMiddleware>.Instance);

    private sealed class StartedResponseFeature : HttpResponseFeature
    {
        public override bool HasStarted => true;
    }
}
