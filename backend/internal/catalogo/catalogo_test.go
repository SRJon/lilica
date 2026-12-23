package catalogo

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

func semeado(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool := testebanco.Novo(t)
	if err := Semear(context.Background(), pool); err != nil {
		t.Fatal(err)
	}
	return pool
}

func totalDoJSON(t *testing.T) int {
	t.Helper()
	var itens []entrada
	if err := json.Unmarshal(cmedJSON, &itens); err != nil {
		t.Fatal(err)
	}
	return len(itens)
}

func totalNoBanco(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()
	var total int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM catalogo_medicamentos`).Scan(&total); err != nil {
		t.Fatal(err)
	}
	return total
}

func TestSemear(t *testing.T) {
	pool := semeado(t)
	if got, want := totalNoBanco(t, pool), totalDoJSON(t); got != want {
		t.Fatalf("linhas no banco = %d, itens no JSON = %d", got, want)
	}
}

func TestSemearDuasVezes(t *testing.T) {
	pool := semeado(t)
	antes := totalNoBanco(t, pool)
	if err := Semear(context.Background(), pool); err != nil {
		t.Fatal(err)
	}
	if depois := totalNoBanco(t, pool); depois != antes {
		t.Fatalf("segunda execução mudou o total: %d -> %d", antes, depois)
	}
}

func TestBuscaPorNome(t *testing.T) {
	pool := semeado(t)
	const nome = "SOLUÇÃO SALINA BALANCEADA - HALEX ISTAR"
	for _, termo := range []string{"solucao salina balanc", "SOLUCAO SALINA", "solução salina"} {
		itens, err := buscar(context.Background(), pool, termo)
		if err != nil {
			t.Fatal(err)
		}
		achou := slices.ContainsFunc(itens, func(i repository.CatalogoMedicamento) bool { return i.Nome == nome })
		if !achou {
			t.Fatalf("busca %q não achou %q: %v", termo, nome, itens)
		}
	}
}

func TestBuscaCurta(t *testing.T) {
	pool := semeado(t)
	for _, termo := range []string{"", "a", " ab ", "ÇÃ"} {
		itens, err := buscar(context.Background(), pool, termo)
		if err != nil {
			t.Fatal(err)
		}
		if itens == nil || len(itens) != 0 {
			t.Fatalf("busca curta %q devolveu %v, esperava lista vazia", termo, itens)
		}
	}
}

func TestCuringa(t *testing.T) {
	pool := semeado(t)
	ctx := context.Background()
	controle, err := buscar(ctx, pool, "ORE")
	if err != nil {
		t.Fatal(err)
	}
	if len(controle) == 0 {
		t.Fatal("controle sem resultado: o teste não prova nada")
	}
	for _, termo := range []string{"___", "%%%", "ORE%", "O_E"} {
		itens, err := buscar(ctx, pool, termo)
		if err != nil {
			t.Fatal(err)
		}
		if len(itens) != 0 {
			t.Fatalf("curinga %q casou %d itens: %v", termo, len(itens), itens)
		}
	}
}

func TestTeto(t *testing.T) {
	pool := semeado(t)
	itens, err := buscar(context.Background(), pool, "com")
	if err != nil {
		t.Fatal(err)
	}
	if len(itens) != 20 {
		t.Fatalf("busca ampla devolveu %d itens, esperava 20", len(itens))
	}
}

func TestQueryInvalida(t *testing.T) {
	mux := http.NewServeMux()
	Rotas(testebanco.Novo(t))[0].Montar(mux)
	casos := map[string]string{
		"sem q":          "/api/catalogo",
		"longa":          "/api/catalogo?q=" + strings.Repeat("a", 101),
		"caractere nulo": "/api/catalogo?q=dip%00irona",
		"utf-8 inválido": "/api/catalogo?q=dip%ffirona",
	}
	for nome, alvo := range casos {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, alvo, nil))
		var corpo struct{ Codigo, Detalhe string }
		if err := json.Unmarshal(rec.Body.Bytes(), &corpo); err != nil {
			t.Fatalf("%s: %v", nome, err)
		}
		if rec.Code != http.StatusUnprocessableEntity || corpo.Codigo != "entrada_invalida" || corpo.Detalhe != "q" {
			t.Errorf("%s: %d %+v, quer 422 entrada_invalida em q", nome, rec.Code, corpo)
		}
	}
}
