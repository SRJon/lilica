// Command api é o servidor do Lilica e os comandos de operação dele.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/comando"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/montagem"
)

const uso = `uso: api [comando]

  servir              migra o banco e atende na PORTA (padrão, sem comando)
  criar-responsavel   --telefone <tel> --nome <nome> --paciente <nome>, com a senha na entrada padrão
  redefinir-senha     --telefone <tel>, com a senha na entrada padrão
  rotas               lista as rotas da API, uma por linha
`

var errUso = errors.New("comando ou argumento desconhecido")

func main() {
	ctx, parar := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	context.AfterFunc(ctx, parar) // o segundo sinal encerra na hora

	err := executar(ctx, os.Args[1:])
	switch {
	case errors.Is(err, errUso):
		// O argumento não é repetido: pode ser uma senha digitada no lugar errado.
		fmt.Fprint(os.Stderr, "erro: ", err, "\n\n", uso)
		os.Exit(2)
	case err != nil:
		fmt.Fprintln(os.Stderr, "erro:", err)
		os.Exit(1)
	}
}

func executar(ctx context.Context, args []string) error {
	nome := "servir"
	if len(args) > 0 {
		nome, args = args[0], args[1:]
	}
	switch nome {
	case "criar-responsavel":
		return noBanco(ctx, comando.CriarResponsavel, args)
	case "redefinir-senha":
		return noBanco(ctx, comando.RedefinirSenha, args)
	}
	if len(args) > 0 {
		return errUso
	}
	switch nome {
	case "servir":
		return servir(ctx)
	case "rotas":
		for _, rota := range montagem.Rotas(montagem.Dependencias{}) {
			fmt.Println(rota.Metodo, rota.Padrao)
		}
		return nil
	}
	return errUso
}

func servir(ctx context.Context) error {
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	slog.SetDefault(logger) // o agendador e o aviso usam o padrão
	cfg, err := config.Ler(os.Getenv)
	if err != nil {
		return err
	}
	return montagem.Servir(ctx, cfg, logger)
}

func noBanco(ctx context.Context, fn func(context.Context, *pgxpool.Pool, io.Reader, []string) error, args []string) error {
	cfg, err := config.Ler(os.Getenv)
	if err != nil {
		return err
	}
	pool, err := montagem.Conectar(ctx, cfg.URLBanco)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := fn(ctx, pool, os.Stdin, args); err != nil {
		return montagem.SemDado(err)
	}
	fmt.Println("feito")
	return nil
}
