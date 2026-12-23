// Package testebanco entrega um banco migrado e dados fictícios aos testes.
package testebanco

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
)

// Novo cria um banco só deste teste, aplica as migrações e apaga o banco no
// fim. Sem TEST_DATABASE_URL o teste falha: pular daria um verde falso.
func Novo(t *testing.T) *pgxpool.Pool {
	t.Helper()
	ctx := context.Background()
	urlBase := os.Getenv("TEST_DATABASE_URL")
	if urlBase == "" {
		t.Fatal("TEST_DATABASE_URL vazia: execute por scripts/testar-backend.sh")
	}
	endereco, err := url.Parse(urlBase)
	if err != nil {
		t.Fatal("TEST_DATABASE_URL não é uma URL")
	}

	nome := "teste_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	administrar(t, urlBase, "CREATE DATABASE "+nome)
	t.Cleanup(func() { administrar(t, urlBase, "DROP DATABASE "+nome+" WITH (FORCE)") })

	endereco.Path = "/" + nome
	if err := banco.Migrar(ctx, endereco.String()); err != nil {
		t.Fatal(err)
	}
	pool, err := banco.Conectar(ctx, endereco.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// administrar executa um comando fora do banco do teste.
func administrar(t *testing.T, url, comando string) {
	t.Helper()
	ctx := context.Background()
	conexao, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conexao.Close(ctx)
	if _, err := conexao.Exec(ctx, comando); err != nil {
		t.Fatal(err)
	}
}

// FamiliaFicticia tem os ids de um paciente e das quatro pessoas dele, todas
// ativas e com o termo aceito.
type FamiliaFicticia struct {
	Paciente    uuid.UUID
	Responsavel uuid.UUID
	Cuidadoras  [3]uuid.UUID
}

var ultimoTelefone atomic.Int64

// Familia grava uma família nova. Cada chamada cria outra, e o teste de
// isolamento usa duas. As contas não aceitam login: o hash não vale para
// senha nenhuma.
func Familia(t *testing.T, pool *pgxpool.Pool) FamiliaFicticia {
	t.Helper()
	ctx := context.Background()
	var f FamiliaFicticia
	err := pool.QueryRow(ctx, `INSERT INTO pacientes (nome, nascimento) VALUES ('Pessoa Fictícia', '1940-01-01') RETURNING id`).
		Scan(&f.Paciente)
	if err != nil {
		t.Fatal(err)
	}
	f.Responsavel = membro(t, pool, f.Paciente, "Responsável Fictício", "responsavel")
	for i, nome := range []string{"Cuidadora Um", "Cuidadora Dois", "Cuidadora Três"} {
		f.Cuidadoras[i] = membro(t, pool, f.Paciente, nome, "cuidadora")
	}
	return f
}

func membro(t *testing.T, pool *pgxpool.Pool, paciente uuid.UUID, nome, papel string) uuid.UUID {
	t.Helper()
	// DDD 00 não existe, então o número nunca é de alguém.
	telefone := fmt.Sprintf("+55009%08d", ultimoTelefone.Add(1))
	var id uuid.UUID
	err := pool.QueryRow(context.Background(), `WITH novo AS (
			INSERT INTO usuarios (nome, telefone, senha_hash, termo_aceito_em)
			VALUES ($1, $2, 'sem-senha', now()) RETURNING id)
		INSERT INTO membros (paciente_id, usuario_id, papel) SELECT $3, id, $4 FROM novo RETURNING usuario_id`,
		nome, telefone, paciente, papel).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}
