using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;

namespace AccountsLens.Application.Persistence.Repositories;

public class EfRepository<TEntity, TKey>(AccountsLensDbContext context) : IRepository<TEntity, TKey>
    where TEntity : class
    where TKey : notnull
{
    private DbSet<TEntity> Set => context.Set<TEntity>();

    public async Task<TEntity?> FindAsync(TKey id, CancellationToken cancellationToken = default)
    {
        return await Set.FindAsync([id], cancellationToken);
    }

    public Task<TEntity?> FirstOrDefaultAsync(Expression<Func<TEntity, bool>> predicate,
        CancellationToken cancellationToken = default)
    {
        return Set.FirstOrDefaultAsync(predicate, cancellationToken);
    }

    public Task<List<TEntity>> ListAsync(CancellationToken cancellationToken = default)
    {
        return Set.ToListAsync(cancellationToken);
    }

    public Task<TResult?> SelectSingleAsync<TResult>(Expression<Func<TEntity, bool>> predicate,
        Expression<Func<TEntity, TResult>> selector, CancellationToken cancellationToken) where TResult : class =>
        Set.AsNoTracking().Where(predicate).Select(selector).SingleOrDefaultAsync(cancellationToken);

    public Task<bool> AnyAsync(Expression<Func<TEntity, bool>> predicate,
        CancellationToken cancellationToken = default)
    {
        return Set.AnyAsync(predicate, cancellationToken);
    }

    public Task<int> CountAsync(Expression<Func<TEntity, bool>>? predicate = null,
        CancellationToken cancellationToken = default)
    {
        return predicate is null
            ? Set.CountAsync(cancellationToken)
            : Set.CountAsync(predicate, cancellationToken);
    }

    public async Task AddAsync(TEntity entity, CancellationToken cancellationToken = default)
    {
        await Set.AddAsync(entity, cancellationToken);
    }

    public Task<int> SaveChangesAsync(CancellationToken cancellationToken = default)
    {
        return context.SaveChangesAsync(cancellationToken);
    }
}
