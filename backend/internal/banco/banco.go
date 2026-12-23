// Package banco abre a conexão, aplica as migrações e delimita transações.
package banco

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	_ "github.com/jackc/pgx/v5/stdlib" // driver "pgx", exigido pelo goose
	"github.com/pressly/goose/v3"

	"github.com/SRJon/lilica/backend/db"
)

// Conectar abre o pool e confirma que o banco responde. Quem chama fecha.
func Conectar(ctx context.Context, url string) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, fmt.Errorf("abrir o banco: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("conectar ao banco: %w", err)
	}
	return pool, nil
}

// Migrar aplica as migrações que faltam. Sem pendência, não altera nada.
func Migrar(ctx context.Context, url string) error {
	conexao, err := sql.Open("pgx", url)
	if err != nil {
		return fmt.Errorf("abrir o banco para migrar: %w", err)
	}
	defer conexao.Close()

	arquivos, err := fs.Sub(db.Migracoes, "migrations")
	if err != nil {
		return fmt.Errorf("ler as migrações: %w", err)
	}
	provedor, err := goose.NewProvider(goose.DialectPostgres, conexao, arquivos)
	if err != nil {
		return fmt.Errorf("preparar as migrações: %w", err)
	}
	if _, err := provedor.Up(ctx); err != nil {
		return fmt.Errorf("aplicar as migrações: %w", err)
	}
	return nil
}

// EmTransacao confirma se fn devolve nil, e desfaz em erro ou pânico.
func EmTransacao(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, pool, fn)
}
