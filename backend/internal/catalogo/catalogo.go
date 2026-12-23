// Package catalogo leva o catálogo CMED ao banco e busca nomes de remédio nele.
package catalogo

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

//go:embed medicamentos_cmed.json
var cmedJSON []byte

// minimoLetras: um trecho mais curto acha quase todo o catálogo, então volta vazio.
const minimoLetras = 3

// escapar troca os curingas do LIKE por texto comum.
var escapar = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// entrada é o formato de cada item do JSON. Categoria não entra na tabela.
type entrada struct {
	EAN        string `json:"ean"`
	Nome       string `json:"nome"`
	Substancia string `json:"substancia"`
	Forma      string `json:"forma"`
}

// Semear grava o catálogo só com a tabela vazia. Outra chamada não altera nada.
func Semear(ctx context.Context, pool *pgxpool.Pool) error {
	var itens []entrada
	if err := json.Unmarshal(cmedJSON, &itens); err != nil {
		return fmt.Errorf("ler o catálogo CMED: %w", err)
	}
	return banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		// Com a trava, uma segunda chamada espera a primeira e enxerga as linhas.
		if _, err := tx.Exec(ctx, `LOCK TABLE catalogo_medicamentos IN EXCLUSIVE MODE`); err != nil {
			return fmt.Errorf("travar o catálogo: %w", err)
		}
		tem, err := repository.New(tx).CatalogoTemItens(ctx)
		if err != nil {
			return fmt.Errorf("ver o catálogo: %w", err)
		}
		if tem {
			return nil
		}
		_, err = tx.CopyFrom(ctx, pgx.Identifier{"catalogo_medicamentos"},
			[]string{"ean", "nome", "substancia", "forma"},
			pgx.CopyFromSlice(len(itens), func(i int) ([]any, error) {
				e := itens[i]
				return []any{e.EAN, e.Nome, e.Substancia, e.Forma}, nil
			}))
		if err != nil {
			return fmt.Errorf("gravar o catálogo: %w", err)
		}
		return nil
	})
}

// tamanhoMaximoTermo é o limite de caracteres de `q` no contrato da API.
const tamanhoMaximoTermo = 100

// lista é a resposta: {"itens": [...]}.
type lista struct {
	Itens []repository.CatalogoMedicamento `json:"itens"`
}

// buscar devolve até 20 itens cujo nome contém o termo, sem acento e sem caixa. Nunca devolve nil.
func buscar(ctx context.Context, pool *pgxpool.Pool, termo string) ([]repository.CatalogoMedicamento, error) {
	termo = strings.TrimSpace(termo)
	if utf8.RuneCountInString(termo) < minimoLetras {
		return []repository.CatalogoMedicamento{}, nil
	}
	itens, err := repository.New(pool).BuscarCatalogo(ctx, escapar.Replace(termo))
	if err != nil {
		return nil, fmt.Errorf("buscar no catálogo: %w", err)
	}
	return itens, nil
}

// Rotas devolve GET /api/catalogo?q=. Exige só sessão.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	return []web.Rota{{
		Metodo: http.MethodGet,
		Padrao: "/api/catalogo",
		Papeis: []string{web.Logado},
		Handler: func(w http.ResponseWriter, r *http.Request) error {
			consulta := r.URL.Query()
			q := consulta.Get("q")
			// O PostgreSQL recusa o caractere nulo e o UTF-8 inválido.
			if !consulta.Has("q") || utf8.RuneCountInString(q) > tamanhoMaximoTermo ||
				!utf8.ValidString(q) || strings.ContainsRune(q, 0) {
				return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", "q")
			}
			itens, err := buscar(r.Context(), pool, q)
			if err != nil {
				return err
			}
			return web.Responder(w, http.StatusOK, lista{Itens: itens})
		},
	}}
}
