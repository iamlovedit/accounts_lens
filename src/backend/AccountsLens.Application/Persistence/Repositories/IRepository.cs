using System.Linq.Expressions;

namespace AccountsLens.Application.Persistence.Repositories;

/// <summary>
/// 泛型仓储，TKey 为实体的单一主键类型（联合主键实体不适用）。
/// 内部通过 <see cref="Microsoft.EntityFrameworkCore.DbContext.Set{TEntity}"/> 解析实体集，
/// 因此实体无需在 <see cref="AccountsLensDbContext"/> 上声明 DbSet 属性，
/// 但必须提供 IEntityTypeConfiguration&lt;T&gt; 以纳入 EF 模型。
/// 查询统一使用表达式参数，不向调用方暴露 IQueryable；
/// 单条投影查询不追踪实体；
/// 仓储方法不自动提交，SaveChangesAsync 由 Application Service 在事务边界处调用。
/// </summary>
public interface IRepository<TEntity, TKey>
    where TEntity : class
    where TKey : notnull
{
    Task<TEntity?> FindAsync(TKey id, CancellationToken cancellationToken = default);

    Task<TEntity?> FirstOrDefaultAsync(Expression<Func<TEntity, bool>> predicate,
        CancellationToken cancellationToken = default);

    Task<List<TEntity>> ListAsync(CancellationToken cancellationToken = default);

    Task<TResult?> SelectSingleAsync<TResult>(Expression<Func<TEntity, bool>> predicate,
        Expression<Func<TEntity, TResult>> selector, CancellationToken cancellationToken) where TResult : class;

    Task<bool> AnyAsync(Expression<Func<TEntity, bool>> predicate,
        CancellationToken cancellationToken = default);

    Task<int> CountAsync(Expression<Func<TEntity, bool>>? predicate = null,
        CancellationToken cancellationToken = default);

    Task AddAsync(TEntity entity, CancellationToken cancellationToken = default);

    Task<int> SaveChangesAsync(CancellationToken cancellationToken = default);
}
