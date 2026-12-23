package comando

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

const (
	telefoneFicticio = "+5500900000001"
	senhaFicticia    = "senha-ficticia"
)

func argsCriar(telefone, paciente string) []string {
	return []string{"--telefone", telefone, "--nome", "Responsável Fictício", "--paciente", paciente}
}

func contar(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func senhaDe(t *testing.T, pool *pgxpool.Pool, telefone string) string {
	t.Helper()
	var hash string
	if err := pool.QueryRow(context.Background(), `SELECT senha_hash FROM usuarios WHERE telefone = $1`, telefone).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	return hash
}

// RF-01: um comando cria a primeira conta e o paciente, com a senha da entrada.
func TestCriar(t *testing.T) {
	pool := testebanco.Novo(t)
	err := CriarResponsavel(context.Background(), pool, strings.NewReader(senhaFicticia+"\n"), argsCriar(telefoneFicticio, "Pessoa Fictícia"))
	if err != nil {
		t.Fatal(err)
	}
	if n := contar(t, pool, `SELECT count(*) FROM usuarios WHERE telefone = $1`, telefoneFicticio); n != 1 {
		t.Fatalf("usuarios: %d, quero 1", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM pacientes WHERE nome = 'Pessoa Fictícia'`); n != 1 {
		t.Fatalf("pacientes: %d, quero 1", n)
	}
	n := contar(t, pool, `SELECT count(*) FROM membros m
		JOIN usuarios u ON u.id = m.usuario_id
		JOIN pacientes p ON p.id = m.paciente_id
		WHERE u.telefone = $1 AND p.nome = 'Pessoa Fictícia' AND m.papel = 'responsavel' AND m.situacao = 'ativo'`, telefoneFicticio)
	if n != 1 {
		t.Fatalf("vínculos de responsável: %d, quero 1", n)
	}
	// Sem a quebra de linha do fim: a senha certa confere e a com ela não.
	if !credencial.Confere(senhaDe(t, pool, telefoneFicticio), senhaFicticia) {
		t.Fatal("a senha da entrada não confere")
	}
	if credencial.Confere(senhaDe(t, pool, telefoneFicticio), senhaFicticia+"\n") {
		t.Fatal("a quebra de linha entrou na senha")
	}
}

// RF-01: telefone repetido volta erro e nada entra no banco.
func TestTelefoneRepetido(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()
	if err := CriarResponsavel(ctx, pool, strings.NewReader(senhaFicticia+"\n"), argsCriar(telefoneFicticio, "Pessoa Fictícia")); err != nil {
		t.Fatal(err)
	}
	err := CriarResponsavel(ctx, pool, strings.NewReader(senhaFicticia+"\n"), argsCriar(telefoneFicticio, "Outra Pessoa"))
	if !errors.Is(err, ErrTelefoneJaCadastrado) {
		t.Fatalf("erro: %v, quero telefone já cadastrado", err)
	}
	if n := contar(t, pool, `SELECT count(*) FROM pacientes WHERE nome = 'Outra Pessoa'`); n != 0 {
		t.Fatalf("paciente da tentativa recusada entrou no banco: %d", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM usuarios`); n != 1 {
		t.Fatalf("usuarios: %d, quero 1", n)
	}
}

// RF-01: a senha vem da entrada padrão. Senha em argumento volta erro e não entra no banco.
func TestSenhaPelaEntrada(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()

	emArgumento := append(argsCriar(telefoneFicticio, "Pessoa Fictícia"), "--senha", senhaFicticia)
	if err := CriarResponsavel(ctx, pool, strings.NewReader(senhaFicticia), emArgumento); err == nil {
		t.Fatal("--senha em argumento foi aceito")
	}
	posicional := append(argsCriar(telefoneFicticio, "Pessoa Fictícia"), senhaFicticia)
	if err := CriarResponsavel(ctx, pool, strings.NewReader(senhaFicticia), posicional); err == nil {
		t.Fatal("senha posicional foi aceita")
	}
	if err := CriarResponsavel(ctx, pool, strings.NewReader("curta\n"), argsCriar(telefoneFicticio, "Pessoa Fictícia")); err == nil {
		t.Fatal("senha curta foi aceita")
	}
	if n := contar(t, pool, `SELECT count(*) FROM usuarios`); n != 0 {
		t.Fatalf("usuarios: %d, quero 0", n)
	}
}

// RF-01: os três argumentos são obrigatórios, e argumento desconhecido volta erro.
func TestArgumentos(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()
	semPaciente := []string{"--telefone", telefoneFicticio, "--nome", "Responsável Fictício"}
	if err := CriarResponsavel(ctx, pool, strings.NewReader(senhaFicticia+"\n"), semPaciente); err == nil {
		t.Fatal("faltou --paciente e o comando aceitou")
	}
	desconhecido := append(argsCriar(telefoneFicticio, "Pessoa Fictícia"), "--cor", "azul")
	if err := CriarResponsavel(ctx, pool, strings.NewReader(senhaFicticia+"\n"), desconhecido); err == nil {
		t.Fatal("argumento desconhecido foi aceito")
	}
	if n := contar(t, pool, `SELECT count(*) FROM usuarios`); n != 0 {
		t.Fatalf("usuarios: %d, quero 0", n)
	}
}

// RF-01: redefinir troca a senha e encerra as sessões antigas.
func TestRedefinir(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()
	if err := CriarResponsavel(ctx, pool, strings.NewReader("senha-antiga-1\n"), argsCriar(telefoneFicticio, "Pessoa Fictícia")); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO sessoes (usuario_id, token_hash, expira_em)
		SELECT id, $2, now() + interval '1 day' FROM usuarios WHERE telefone = $1`,
		telefoneFicticio, credencial.HashDoToken("token-ficticio")); err != nil {
		t.Fatal(err)
	}

	if err := RedefinirSenha(ctx, pool, strings.NewReader("senha-nova-1\n"), []string{"--telefone", telefoneFicticio}); err != nil {
		t.Fatal(err)
	}
	hash := senhaDe(t, pool, telefoneFicticio)
	if !credencial.Confere(hash, "senha-nova-1") {
		t.Fatal("a senha nova não vale")
	}
	if credencial.Confere(hash, "senha-antiga-1") {
		t.Fatal("a senha antiga ainda vale")
	}
	if n := contar(t, pool, `SELECT count(*) FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
		WHERE u.telefone = $1 AND s.revogada_em IS NULL`, telefoneFicticio); n != 0 {
		t.Fatalf("sessões ainda abertas: %d, quero 0", n)
	}
}

// RF-01: redefinir com senha em argumento volta erro e não troca a senha.
func TestRedefinirSenhaEmArgumento(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()
	if err := CriarResponsavel(ctx, pool, strings.NewReader("senha-antiga-1\n"), argsCriar(telefoneFicticio, "Pessoa Fictícia")); err != nil {
		t.Fatal(err)
	}
	args := []string{"--telefone", telefoneFicticio, "--senha", "senha-nova-1"}
	if err := RedefinirSenha(ctx, pool, strings.NewReader(senhaFicticia), args); err == nil {
		t.Fatal("--senha em argumento foi aceito")
	}
	if !credencial.Confere(senhaDe(t, pool, telefoneFicticio), "senha-antiga-1") {
		t.Fatal("a senha mudou apesar do erro")
	}
}

// RF-01: telefone sem conta volta erro.
func TestRedefinirDesconhecido(t *testing.T) {
	pool := testebanco.Novo(t)
	err := RedefinirSenha(context.Background(), pool, strings.NewReader("senha-nova-1\n"), []string{"--telefone", telefoneFicticio})
	if !errors.Is(err, ErrContaInexistente) {
		t.Fatalf("erro: %v, quero conta inexistente", err)
	}
}

func TestArgumentoDesconhecidoNaoVaza(t *testing.T) {
	err := RedefinirSenha(context.Background(), nil, strings.NewReader(senhaFicticia), []string{"--" + senhaFicticia})
	if err == nil || strings.Contains(err.Error(), senhaFicticia) {
		t.Fatalf("erro = %v, quer erro sem o que foi digitado", err)
	}
}

// errosDoBanco guarda o SQLSTATE de cada comando que o banco recusou.
type errosDoBanco struct{ codigos []string }

func (e *errosDoBanco) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return ctx
}

func (e *errosDoBanco) TraceQueryEnd(_ context.Context, _ *pgx.Conn, fim pgx.TraceQueryEndData) {
	var recusa *pgconn.PgError
	if errors.As(fim.Err, &recusa) {
		e.codigos = append(e.codigos, recusa.Code)
	}
}

// O PostgreSQL grava no log o telefone que viola o índice único. A recusa tem de
// sair sem erro do banco.
func TestTelefoneRepetidoSemErroDoBanco(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()
	if err := CriarResponsavel(ctx, pool, strings.NewReader(senhaFicticia+"\n"), argsCriar(telefoneFicticio, "Pessoa Fictícia")); err != nil {
		t.Fatal(err)
	}
	erros := &errosDoBanco{}
	cfg := pool.Config()
	cfg.ConnConfig.Tracer = erros
	vigiado, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer vigiado.Close()
	// Prova que o vigia enxerga a violação.
	if _, err := vigiado.Exec(ctx, `INSERT INTO usuarios (nome, telefone, senha_hash) VALUES ('Fictício', $1, 'x')`, telefoneFicticio); err == nil || len(erros.codigos) != 1 {
		t.Fatalf("o vigia não viu a violação: %v, erro %v", erros.codigos, err)
	}
	erros.codigos = nil

	err = CriarResponsavel(ctx, vigiado, strings.NewReader(senhaFicticia+"\n"), argsCriar(telefoneFicticio, "Outra Pessoa"))
	if !errors.Is(err, ErrTelefoneJaCadastrado) {
		t.Fatalf("erro: %v, quero telefone já cadastrado", err)
	}
	if len(erros.codigos) != 0 {
		t.Errorf("o banco recusou com %v, quero nenhum erro", erros.codigos)
	}
}
