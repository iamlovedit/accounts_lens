using AccountsLens.Application.Auth;
using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;

namespace AccountsLens.Application.Services;

/// <summary>
/// <see cref="IEventService"/> 默认实现。枚举在写入边界统一转换：
/// 动作/事件类型/结果 → SCREAMING_SNAKE_CASE，资源类型 → PascalCase（见 <see cref="EventNaming"/>）。
/// 仅 Add 到当前 DbContext，不自行提交，与调用方用例同一事务落库。
/// </summary>
public sealed class EventService(
    IRepository<AuditLogEntity, Guid> auditLogs,
    IRepository<SecurityEventEntity, Guid> securityEvents,
    ICurrentUser currentUser, TimeProvider clock) : IEventService
{
    public async Task AuditAsync(AuditAction action, AuditResourceType resourceType, string? resourceId,
        EventResult result, string? details = null, Guid? actorUserId = null,
        string? actorRole = null, CancellationToken cancellationToken = default)
    {
        var entity = new AuditLogEntity
        {
            OccurredAt = clock.GetUtcNow(),
            Action = EventNaming.ToScreamingSnakeCase(action),
            ResourceType = EventNaming.ToPascalCase(resourceType),
            ResourceId = resourceId,
            Result = EventNaming.ToScreamingSnakeCase(result),
            ActorUserId = actorUserId ?? currentUser.UserId,
            ActorRole = actorRole ?? currentUser.Role,
            Details = details
        };
        await auditLogs.AddAsync(entity, cancellationToken);
    }

    public async Task SecurityAsync(SecurityEventType eventType, EventResult result, string? details = null,
        Guid? actorUserId = null, string? actorRole = null, LoginEventSource? loginSource = null,
        CancellationToken cancellationToken = default)
    {
        var entity = new SecurityEventEntity
        {
            OccurredAt = clock.GetUtcNow(),
            EventType = EventNaming.ToScreamingSnakeCase(eventType),
            Result = EventNaming.ToScreamingSnakeCase(result),
            ActorUserId = actorUserId ?? currentUser.UserId,
            ActorRole = actorRole ?? currentUser.Role,
            Details = details,
            LoginMethod = loginSource?.Method,
            SourceNetwork = loginSource?.Network
        };
        await securityEvents.AddAsync(entity, cancellationToken);
    }
}
