-- A budget is a monthly limit per category and currency (ADR 0054): "Food: 2,000 PLN and 300 EUR".
-- Each is compared with the spending in its own currency; none is added to another.

-- name: SetBudget :exec
INSERT INTO budgets (user_id, category_id, currency, amount_minor, updated_at)
VALUES (@user_id, @category_id, @currency, @amount_minor, @now)
ON CONFLICT (user_id, category_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor, updated_at = excluded.updated_at;

-- name: ListBudgets :many
SELECT b.category_id, c.name, b.currency::text AS currency, b.amount_minor, b.updated_at
FROM budgets b JOIN categories c ON c.id = b.category_id
WHERE b.user_id = @user_id
ORDER BY c.name COLLATE pl_natural, b.category_id, b.currency;

-- name: DeleteBudget :execrows
DELETE FROM budgets WHERE user_id = @user_id AND category_id = @category_id AND currency = @currency;

-- name: BudgetAmountForUpdate :one
-- A category's budget in one currency before an assistant change sets it (ADR 0030).
SELECT amount_minor FROM budgets WHERE user_id = @user_id AND category_id = @category_id AND currency = @currency FOR UPDATE;
