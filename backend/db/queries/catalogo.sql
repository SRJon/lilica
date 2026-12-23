-- name: CatalogoTemItens :one
SELECT EXISTS (SELECT 1 FROM catalogo_medicamentos) AS tem;

-- name: BuscarCatalogo :many
-- Busca por trecho, sem acento e sem diferença de caixa, em no máximo 20 itens.
-- O termo chega com `%`, `_` e `\` já escapados pelo código.
SELECT ean, nome, substancia, forma
FROM catalogo_medicamentos
WHERE translate(lower(nome), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')
      LIKE '%' || translate(lower($1::text), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') || '%'
ORDER BY nome
LIMIT 20;
