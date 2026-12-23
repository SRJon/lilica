package aviso

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

var ctx = context.Background()

func executar(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(ctx, sql, args...); err != nil {
		t.Fatal(err)
	}
}

func contar(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func enfileirar(t *testing.T, pool *pgxpool.Pool, a Aviso) {
	t.Helper()
	if err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error { return Enfileirar(ctx, tx, a) }); err != nil {
		t.Fatal(err)
	}
}

func despachar(t *testing.T, pool *pgxpool.Pool, emissor push.Emissor) int {
	t.Helper()
	n, err := Despachar(ctx, pool, emissor)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// vencerEspera põe na hora o próximo envio de tudo que está pendente.
func vencerEspera(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	executar(t, pool, `UPDATE notificacoes SET proxima_em = now() - interval '1 second' WHERE enviada_em IS NULL`)
}

// abrirSessao devolve o token de login e o id da sessão nova.
func abrirSessao(t *testing.T, pool *pgxpool.Pool, usuario uuid.UUID) (string, uuid.UUID) {
	t.Helper()
	token := uuid.NewString()
	var id uuid.UUID
	err := pool.QueryRow(ctx, `INSERT INTO sessoes (usuario_id, token_hash, expira_em)
		VALUES ($1, $2, now() + interval '1 day') RETURNING id`, usuario, credencial.HashDoToken(token)).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return token, id
}

// aparelho grava um aparelho com sessão própria e devolve a sessão.
func aparelho(t *testing.T, pool *pgxpool.Pool, usuario uuid.UUID, token string) uuid.UUID {
	t.Helper()
	_, sessao := abrirSessao(t, pool, usuario)
	executar(t, pool, `INSERT INTO dispositivos (id, usuario_id, sessao_id, token, plataforma)
		VALUES ($1, $2, $3, $4, 'android')`, uuid.New(), usuario, sessao, token)
	return sessao
}

func destinatarios(t *testing.T, pool *pgxpool.Pool) []uuid.UUID {
	t.Helper()
	linhas, err := pool.Query(ctx, `SELECT destinatario_id FROM notificacoes`)
	if err != nil {
		t.Fatal(err)
	}
	ids, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		t.Fatal(err)
	}
	return ids
}

func conferirDestinatarios(t *testing.T, pool *pgxpool.Pool, esperados ...uuid.UUID) {
	t.Helper()
	ordenar := func(ids []uuid.UUID) []string {
		var s []string
		for _, id := range ids {
			s = append(s, id.String())
		}
		slices.Sort(s)
		return s
	}
	if obtidos := ordenar(destinatarios(t, pool)); !slices.Equal(obtidos, ordenar(esperados)) {
		t.Fatalf("destinatários = %v, esperado %v", obtidos, ordenar(esperados))
	}
}

func tokensDe(f *push.Falso) []string {
	var tokens []string
	for _, e := range f.Envios() {
		tokens = append(tokens, e.Token)
	}
	slices.Sort(tokens)
	return tokens
}

// emissorFunc adapta uma função a push.Emissor.
type emissorFunc func(ctx context.Context, token string, tipo push.Tipo) error

func (f emissorFunc) Enviar(ctx context.Context, token string, tipo push.Tipo) error {
	return f(ctx, token, tipo)
}

func avisoPara(f testebanco.FamiliaFicticia, para Publico) Aviso {
	return Aviso{Paciente: f.Paciente, Tipo: push.TipoLembreteDose, Assunto: "assunto-1", Para: para}
}

func abrirPlantao(t *testing.T, pool *pgxpool.Pool, f testebanco.FamiliaFicticia, cuidadora uuid.UUID, ha time.Duration) {
	t.Helper()
	executar(t, pool, `INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, $3)`,
		f.Paciente, cuidadora, time.Now().Add(-ha))
}

func remover(t *testing.T, pool *pgxpool.Pool, f testebanco.FamiliaFicticia, usuario uuid.UUID) {
	t.Helper()
	executar(t, pool, `UPDATE membros SET situacao = 'removido' WHERE paciente_id = $1 AND usuario_id = $2`, f.Paciente, usuario)
}

func TestChaveUnica(t *testing.T) {
	pool := testebanco.Novo(t)
	f, outra := testebanco.Familia(t, pool), testebanco.Familia(t, pool)
	a := avisoPara(f, Todos)
	enfileirar(t, pool, a)
	enfileirar(t, pool, a)
	conferirDestinatarios(t, pool, f.Responsavel, f.Cuidadoras[0], f.Cuidadoras[1], f.Cuidadoras[2])

	// Outro assunto e outro tipo são avisos novos.
	a.Assunto = "assunto-2"
	enfileirar(t, pool, a)
	a.Tipo = push.TipoDoseAtrasada
	enfileirar(t, pool, a)
	if n := len(destinatarios(t, pool)); n != 12 {
		t.Fatalf("linhas = %d, esperado 12", n)
	}

	// Quem cuida de dois pacientes recebe o aviso dos dois, com o mesmo assunto.
	executar(t, pool, `INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'responsavel')`, outra.Paciente, f.Responsavel)
	enfileirar(t, pool, Aviso{Paciente: outra.Paciente, Tipo: a.Tipo, Assunto: a.Assunto, Para: Responsaveis})
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE paciente_id = $1`, outra.Paciente); n != 2 {
		t.Fatalf("linhas do outro paciente = %d, esperado 2", n)
	}
}

func TestNaTransacaoDoFato(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	desfeito := errors.New("fato desfeito")
	err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		if err := Enfileirar(ctx, tx, avisoPara(f, Todos)); err != nil {
			return err
		}
		return desfeito
	})
	if !errors.Is(err, desfeito) {
		t.Fatal(err)
	}
	conferirDestinatarios(t, pool)
}

func TestPublico(t *testing.T) {
	pool := testebanco.Novo(t)
	soResponsavel := func(f testebanco.FamiliaFicticia) []uuid.UUID { return []uuid.UUID{f.Responsavel} }
	asCuidadoras := func(f testebanco.FamiliaFicticia) []uuid.UUID { return f.Cuidadoras[:] }
	todos := func(f testebanco.FamiliaFicticia) []uuid.UUID {
		return append([]uuid.UUID{f.Responsavel}, f.Cuidadoras[:]...)
	}
	casos := []struct {
		para                   Publico
		semPlantao, comPlantao func(f testebanco.FamiliaFicticia) []uuid.UUID
	}{
		{Responsaveis, soResponsavel, soResponsavel},
		{Cuidadoras, asCuidadoras, asCuidadoras},
		{Todos, todos, todos},
		// RF-05 e RF-31: responsável e plantão. Sem plantão, só o responsável.
		{ResponsaveisEPlantao, soResponsavel, func(f testebanco.FamiliaFicticia) []uuid.UUID {
			return []uuid.UUID{f.Responsavel, f.Cuidadoras[0]}
		}},
	}
	for _, c := range casos {
		t.Run(string(c.para), func(t *testing.T) {
			defer executar(t, pool, `DELETE FROM notificacoes`)
			f := testebanco.Familia(t, pool)
			enfileirar(t, pool, avisoPara(f, c.para))
			conferirDestinatarios(t, pool, c.semPlantao(f)...)
			executar(t, pool, `DELETE FROM notificacoes`)
			abrirPlantao(t, pool, f, f.Cuidadoras[0], time.Hour)
			enfileirar(t, pool, avisoPara(f, c.para))
			conferirDestinatarios(t, pool, c.comPlantao(f)...)
		})
	}
}

// RF-11.
func TestPlantaoOuTodas(t *testing.T) {
	pool := testebanco.Novo(t)
	casos := []struct {
		nome      string
		preparar  func(f testebanco.FamiliaFicticia)
		esperadas []int
	}{
		{"sem plantão", func(testebanco.FamiliaFicticia) {
			// O plantão de outro paciente não conta aqui.
			outra := testebanco.Familia(t, pool)
			abrirPlantao(t, pool, outra, outra.Cuidadoras[0], time.Hour)
		}, []int{0, 1, 2}},
		{"com plantão", func(f testebanco.FamiliaFicticia) {
			abrirPlantao(t, pool, f, f.Cuidadoras[1], 23*time.Hour)
		}, []int{1}},
		{"plantão encerrado", func(f testebanco.FamiliaFicticia) {
			abrirPlantao(t, pool, f, f.Cuidadoras[1], time.Hour)
			executar(t, pool, `UPDATE plantoes SET fim = now() WHERE paciente_id = $1`, f.Paciente)
		}, []int{0, 1, 2}},
		{"plantão de 24 horas já terminou", func(f testebanco.FamiliaFicticia) {
			abrirPlantao(t, pool, f, f.Cuidadoras[1], 24*time.Hour)
		}, []int{0, 1, 2}},
		{"plantão de quem foi removida", func(f testebanco.FamiliaFicticia) {
			abrirPlantao(t, pool, f, f.Cuidadoras[1], time.Hour)
			remover(t, pool, f, f.Cuidadoras[1])
		}, []int{0, 2}},
	}
	for _, c := range casos {
		t.Run(c.nome, func(t *testing.T) {
			defer executar(t, pool, `DELETE FROM notificacoes`)
			f := testebanco.Familia(t, pool)
			c.preparar(f)
			enfileirar(t, pool, avisoPara(f, PlantaoOuTodas))
			var ids []uuid.UUID
			for _, i := range c.esperadas {
				ids = append(ids, f.Cuidadoras[i])
			}
			conferirDestinatarios(t, pool, ids...)
		})
	}
}

func TestSoMembroAtivo(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Cuidadoras[0], "aparelho-0")
	aparelho(t, pool, f.Cuidadoras[1], "aparelho-1")
	remover(t, pool, f, f.Cuidadoras[2])
	enfileirar(t, pool, avisoPara(f, Cuidadoras))
	conferirDestinatarios(t, pool, f.Cuidadoras[0], f.Cuidadoras[1])

	// Removida com o aviso já na fila: o despacho também não envia.
	remover(t, pool, f, f.Cuidadoras[0])
	falso := &push.Falso{}
	despachar(t, pool, falso)
	if tokens := tokensDe(falso); !slices.Equal(tokens, []string{"aparelho-1"}) {
		t.Fatalf("enviados = %v", tokens)
	}
}

func TestExceto(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	a := avisoPara(f, Todos)
	a.Exceto = f.Cuidadoras[0]
	enfileirar(t, pool, a)
	conferirDestinatarios(t, pool, f.Responsavel, f.Cuidadoras[1], f.Cuidadoras[2])
}

func TestAvisoInvalido(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	casos := map[string]func(*Aviso){
		"tipo":    func(a *Aviso) { a.Tipo = "inventado" },
		"assunto": func(a *Aviso) { a.Assunto = "" },
		"publico": func(a *Aviso) { a.Para = "" },
	}
	for nome, estragar := range casos {
		t.Run(nome, func(t *testing.T) {
			a := avisoPara(f, Todos)
			estragar(&a)
			err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error { return Enfileirar(ctx, tx, a) })
			if !errors.Is(err, ErrAvisoInvalido) {
				t.Fatalf("erro = %v, esperado ErrAvisoInvalido", err)
			}
		})
	}
}

func TestDoisDespachantes(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "aparelho-r")
	const total = 20
	for i := range total {
		a := avisoPara(f, Responsaveis)
		a.Assunto = fmt.Sprint("assunto-", i)
		enfileirar(t, pool, a)
	}

	var (
		mu     sync.Mutex
		envios int
		turma  sync.WaitGroup
		somas  [2]int
		erros  [2]error
	)
	lento := emissorFunc(func(context.Context, string, push.Tipo) error {
		time.Sleep(5 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		envios++
		return nil
	})
	largada := make(chan struct{})
	for i := range 2 {
		turma.Go(func() {
			<-largada
			somas[i], erros[i] = Despachar(ctx, pool, lento)
		})
	}
	close(largada)
	turma.Wait()
	if err := errors.Join(erros[:]...); err != nil {
		t.Fatal(err)
	}
	if envios != total || somas[0]+somas[1] != total {
		t.Fatalf("envios = %d, somas = %v, esperado %d", envios, somas, total)
	}
	if somas[0] == 0 || somas[1] == 0 {
		t.Fatalf("um despachante ficou parado: %v", somas)
	}
	if n := despachar(t, pool, lento); n != 0 {
		t.Fatalf("reenviou %d", n)
	}
}

// Uma linha travada por outra transação não segura o despacho das demais.
func TestLinhaTravadaNaoSegura(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "aparelho-r")
	for _, assunto := range []string{"assunto-1", "assunto-2"} {
		a := avisoPara(f, Responsaveis)
		a.Assunto = assunto
		enfileirar(t, pool, a)
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT 1 FROM notificacoes ORDER BY proxima_em, id LIMIT 1 FOR UPDATE`); err != nil {
		t.Fatal(err)
	}
	prazo, cancelar := context.WithTimeout(ctx, 5*time.Second)
	defer cancelar()
	if n, err := Despachar(prazo, pool, &push.Falso{}); n != 1 || err != nil {
		t.Fatalf("enviados = %d, erro = %v", n, err)
	}
}

// O envio pode levar 20 segundos. Nesse tempo a linha fica livre e nenhuma
// conexão do pool fica presa.
func TestEnvioSemTrava(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "aparelho-r")
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	emissor := emissorFunc(func(context.Context, string, push.Tipo) error {
		if n := pool.Stat().AcquiredConns(); n != 0 {
			t.Errorf("conexões presas no envio = %d", n)
		}
		if _, err := pool.Exec(ctx, `SELECT 1 FROM notificacoes FOR UPDATE NOWAIT`); err != nil {
			t.Errorf("linha travada no envio: %v", err)
		}
		// A reserva dura mais que o prazo do aviso somado ao pior envio.
		if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE proxima_em < now() + interval '80 seconds'`); n != 0 {
			t.Error("reserva mais curta que o pior caso do envio")
		}
		return nil
	})
	if n := despachar(t, pool, emissor); n != 1 {
		t.Fatalf("enviados = %d", n)
	}
}

func TestQuedaNoMeio(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "aparelho-r")
	enfileirar(t, pool, avisoPara(f, Responsaveis))

	quedas := 0
	cair := emissorFunc(func(context.Context, string, push.Tipo) error {
		quedas++
		panic("queda")
	})
	tentar := func() {
		defer func() { _ = recover() }()
		_, _ = Despachar(ctx, pool, cair)
	}
	tentar()
	// Com a reserva em vigor, ninguém repete. Depois dela, o aviso volta.
	falso := &push.Falso{}
	if n := despachar(t, pool, falso); n != 0 {
		t.Fatalf("enviou durante a reserva: %d", n)
	}
	vencerEspera(t, pool)
	if n := despachar(t, pool, falso); n != 1 {
		t.Fatalf("aviso perdido na queda: %d", n)
	}

	// Queda em toda tentativa também para na quinta.
	b := avisoPara(f, Responsaveis)
	b.Assunto = "assunto-2"
	enfileirar(t, pool, b)
	quedas = 0
	for range 7 {
		tentar()
		vencerEspera(t, pool)
	}
	if quedas != 5 {
		t.Fatalf("quedas = %d, esperado 5", quedas)
	}
}

// Quem perdeu a reserva não mexe na espera de quem a tem agora.
func TestReservaPerdida(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "aparelho-r")
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	despachar(t, pool, emissorFunc(func(context.Context, string, push.Tipo) error {
		executar(t, pool, `UPDATE notificacoes SET tentativas = tentativas + 1, proxima_em = now() + interval '1 hour'`)
		return errors.New("falha atrasada")
	}))
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE proxima_em > now() + interval '50 minutes'`); n != 1 {
		t.Fatal("a falha atrasada mudou a reserva de outro despacho")
	}
}

// O desligamento cancela o contexto. O envio que já saiu fica marcado.
func TestDesligamento(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "aparelho-r")
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	vivo, desligar := context.WithCancel(ctx)
	defer desligar()
	_, _ = Despachar(vivo, pool, emissorFunc(func(context.Context, string, push.Tipo) error {
		desligar()
		return nil
	}))
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE enviada_em IS NOT NULL`); n != 1 {
		t.Fatal("o envio feito antes do desligamento não ficou marcado")
	}
}

func TestTentativas(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "aparelho-r")
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	chamadas := 0
	falha := emissorFunc(func(context.Context, string, push.Tipo) error {
		chamadas++
		return errors.New("provedor fora do ar")
	})
	var anterior, total float64
	for i := range 5 {
		if n := despachar(t, pool, falha); n != 0 {
			t.Fatalf("contou %d envios com falha", n)
		}
		// Antes da hora, o despacho não repete.
		despachar(t, pool, falha)
		if chamadas != i+1 {
			t.Fatalf("chamadas = %d, esperado %d", chamadas, i+1)
		}
		var espera float64
		if err := pool.QueryRow(ctx, `SELECT extract(epoch FROM proxima_em - now())::float8 FROM notificacoes`).Scan(&espera); err != nil {
			t.Fatal(err)
		}
		if espera < anterior*1.5 || espera <= 0 {
			t.Fatalf("espera %d = %.0f s, anterior %.0f s", i+1, espera, anterior)
		}
		anterior = espera
		if i < 4 {
			total += espera
		}
		vencerEspera(t, pool)
	}
	if total < 40*60 {
		t.Errorf("a fila desiste depois de %.0f s, e uma queda de 40 minutos perderia o aviso", total)
	}
	falso := &push.Falso{}
	if n := despachar(t, pool, falso); n != 0 || len(falso.Envios()) != 0 {
		t.Fatal("enviou depois de cinco falhas")
	}
}

func TestTokenInvalido(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	for _, token := range []string{"bom-1", "morto", "bom-2"} {
		aparelho(t, pool, f.Responsavel, token)
	}
	aparelho(t, pool, f.Cuidadoras[0], "de-outra-pessoa")
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	var recebidos []string
	emissor := emissorFunc(func(_ context.Context, token string, _ push.Tipo) error {
		if token == "morto" {
			return fmt.Errorf("envio: %w", push.ErrTokenInvalido)
		}
		recebidos = append(recebidos, token)
		return nil
	})
	if n := despachar(t, pool, emissor); n != 1 {
		t.Fatalf("enviados = %d", n)
	}
	slices.Sort(recebidos)
	if !slices.Equal(recebidos, []string{"bom-1", "bom-2"}) {
		t.Fatalf("recebidos = %v", recebidos)
	}
	if n := contar(t, pool, `SELECT count(*) FROM dispositivos WHERE token = 'morto'`); n != 0 {
		t.Fatal("o aparelho morto continua")
	}
	if n := contar(t, pool, `SELECT count(*) FROM dispositivos`); n != 3 {
		t.Fatalf("aparelhos = %d, esperado 3", n)
	}
}

// Falha comum não apaga aparelho, e o aviso que chegou a um aparelho não repete.
func TestFalhaEmUmAparelho(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "bom")
	aparelho(t, pool, f.Responsavel, "instavel")
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	recebidos := 0
	emissor := emissorFunc(func(_ context.Context, token string, _ push.Tipo) error {
		if token == "instavel" {
			return errors.New("provedor respondeu 500")
		}
		recebidos++
		return nil
	})
	despachar(t, pool, emissor)
	vencerEspera(t, pool)
	despachar(t, pool, emissor)
	if recebidos != 1 {
		t.Fatalf("recebidos = %d, esperado 1", recebidos)
	}
	if n := contar(t, pool, `SELECT count(*) FROM dispositivos`); n != 2 {
		t.Fatalf("aparelhos = %d, esperado 2", n)
	}
}

// RF-13: com a sessão revogada ou vencida, o aparelho não recebe.
func TestSoSessaoAtiva(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	aparelho(t, pool, f.Responsavel, "ativo")
	revogada := aparelho(t, pool, f.Responsavel, "revogado")
	vencida := aparelho(t, pool, f.Responsavel, "vencido")
	executar(t, pool, `UPDATE sessoes SET revogada_em = now() WHERE id = $1`, revogada)
	executar(t, pool, `UPDATE sessoes SET expira_em = now() - interval '1 second' WHERE id = $1`, vencida)
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	falso := &push.Falso{}
	despachar(t, pool, falso)
	if tokens := tokensDe(falso); !slices.Equal(tokens, []string{"ativo"}) {
		t.Fatalf("enviados = %v", tokens)
	}
}

// Sem aparelho não há envio. O aviso espera, e sai quando o aparelho aparece.
func TestSemAparelho(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	falso := &push.Falso{}
	if n := despachar(t, pool, falso); n != 0 {
		t.Fatalf("contou %d envios sem aparelho", n)
	}
	aparelho(t, pool, f.Responsavel, "novo")
	vencerEspera(t, pool)
	if n := despachar(t, pool, falso); n != 1 {
		t.Fatalf("enviados = %d", n)
	}
}

// api monta as rotas atrás da sessão de verdade.
func api(pool *pgxpool.Pool) http.Handler {
	s := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example/", CookieSeguro: true})
	mux := http.NewServeMux()
	for _, rota := range append(Rotas(pool), s.Rotas()...) {
		rota.Montar(mux)
	}
	return s.Autenticar(mux)
}

func pedir(h http.Handler, metodo, caminho, login, corpo string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(metodo, caminho, strings.NewReader(corpo))
	r.Header.Set("Authorization", "Bearer "+login)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func conferirErro(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	var e struct{ Codigo, Detalhe string }
	_ = json.Unmarshal(w.Body.Bytes(), &e)
	if w.Code != status || e.Codigo != codigo || e.Detalhe != detalhe {
		t.Fatalf("resposta = %d %s, esperado %d %s %q", w.Code, w.Body, status, codigo, detalhe)
	}
}

func conferirStatus(t *testing.T, w *httptest.ResponseRecorder, status int) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("resposta = %d %s, esperado %d", w.Code, w.Body, status)
	}
}

func corpoDe(token string) string {
	return fmt.Sprintf(`{"token":%q,"plataforma":"android"}`, token)
}

func donoDe(t *testing.T, pool *pgxpool.Pool, token string) (dono, sessao uuid.UUID) {
	t.Helper()
	if err := pool.QueryRow(ctx, `SELECT usuario_id, sessao_id FROM dispositivos WHERE token = $1`, token).Scan(&dono, &sessao); err != nil {
		t.Fatal(err)
	}
	return dono, sessao
}

func TestTokenTrocaDeDono(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(pool)
	loginA, _ := abrirSessao(t, pool, f.Cuidadoras[0])
	loginB, sessaoB := abrirSessao(t, pool, f.Cuidadoras[1])

	for _, mesmoID := range []bool{false, true} {
		t.Run(fmt.Sprint("mesmo id ", mesmoID), func(t *testing.T) {
			token, idDeA, idDeB := fmt.Sprint("token-", mesmoID), uuid.NewString(), uuid.NewString()
			if mesmoID {
				idDeB = idDeA
			}
			conferirStatus(t, pedir(h, "PUT", "/api/dispositivos/"+idDeA, loginA, corpoDe(token)), 204)
			conferirStatus(t, pedir(h, "PUT", "/api/dispositivos/"+idDeB, loginB, corpoDe(token)), 204)
			if dono, sessao := donoDe(t, pool, token); dono != f.Cuidadoras[1] || sessao != sessaoB {
				t.Fatal("o token não passou para a pessoa e a sessão novas")
			}
		})
	}

	// Outro login da mesma pessoa leva o aparelho para a sessão nova.
	loginB2, sessaoB2 := abrirSessao(t, pool, f.Cuidadoras[1])
	conferirStatus(t, pedir(h, "PUT", "/api/dispositivos/"+uuid.NewString(), loginB2, corpoDe("token-false")), 204)
	if _, sessao := donoDe(t, pool, "token-false"); sessao != sessaoB2 {
		t.Fatal("o aparelho ficou na sessão antiga")
	}
}

func TestSairParaDeReceber(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(pool)
	login, _ := abrirSessao(t, pool, f.Responsavel)
	conferirStatus(t, pedir(h, "PUT", "/api/dispositivos/"+uuid.NewString(), login, corpoDe("aparelho-r")), 204)
	if w := pedir(h, "DELETE", "/api/sessoes/atual", login, ""); w.Code/100 != 2 {
		t.Fatalf("sair = %d", w.Code)
	}
	enfileirar(t, pool, avisoPara(f, Responsaveis))
	falso := &push.Falso{}
	if despachar(t, pool, falso); len(falso.Envios()) != 0 {
		t.Fatal("enviou para quem saiu")
	}
}

func TestGravarDispositivo(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(pool)
	loginA, _ := abrirSessao(t, pool, f.Cuidadoras[0])
	loginB, _ := abrirSessao(t, pool, f.Cuidadoras[1])
	caminho := "/api/dispositivos/" + uuid.NewString()

	conferirStatus(t, pedir(h, "PUT", caminho, loginA, corpoDe("token-1")), 204)
	conferirStatus(t, pedir(h, "PUT", caminho, loginA, corpoDe("token-1")), 204)
	// O provedor troca o token do aparelho de tempos em tempos.
	conferirStatus(t, pedir(h, "PUT", caminho, loginA, corpoDe("token-2")), 204)
	if n := contar(t, pool, `SELECT count(*) FROM dispositivos`); n != 1 {
		t.Fatalf("aparelhos = %d, esperado 1", n)
	}

	// Id de outra pessoa, com outro token, não muda de mão. E o pedido recusado
	// não apaga o aparelho que já tinha aquele token.
	conferirStatus(t, pedir(h, "PUT", "/api/dispositivos/"+uuid.NewString(), loginB, corpoDe("token-b")), 204)
	conferirErro(t, pedir(h, "PUT", caminho, loginB, corpoDe("token-b")), 409, "id_em_uso", "")
	if dono, _ := donoDe(t, pool, "token-2"); dono != f.Cuidadoras[0] {
		t.Fatal("o aparelho mudou de dono")
	}
	if dono, _ := donoDe(t, pool, "token-b"); dono != f.Cuidadoras[1] {
		t.Fatal("o aparelho do pedido recusado sumiu")
	}
}

func TestEntradaDoDispositivo(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(pool)
	login, _ := abrirSessao(t, pool, f.Responsavel)
	caminho := "/api/dispositivos/" + uuid.NewString()
	// Texto que não comprime passa do limite do índice único do banco.
	bruto := make([]byte, 3000)
	sorteio := rand.New(rand.NewPCG(1, 2))
	for i := range bruto {
		bruto[i] = byte(sorteio.Uint32())
	}
	casos := []struct{ nome, caminho, corpo, campo string }{
		{"id inválido", "/api/dispositivos/abc", corpoDe("t"), "id"},
		{"sem token", caminho, `{"plataforma":"web"}`, "token"},
		{"token longo", caminho, corpoDe(strings.Repeat("a", 4097)), "token"},
		{"token fora do índice", caminho, corpoDe(base64.StdEncoding.EncodeToString(bruto)), "token"},
		{"plataforma fora da lista", caminho, `{"token":"t","plataforma":"ios"}`, "plataforma"},
		{"chave desconhecida", caminho, `{"token":"t","plataforma":"web","usuario_id":"x"}`, "usuario_id"},
	}
	for _, c := range casos {
		t.Run(c.nome, func(t *testing.T) {
			conferirErro(t, pedir(h, "PUT", c.caminho, login, c.corpo), 422, "entrada_invalida", c.campo)
		})
	}
	conferirStatus(t, pedir(h, "PUT", caminho, login, corpoDe(strings.Repeat("a", 4096))), 204)
}

func TestApagarDispositivo(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(pool)
	loginA, _ := abrirSessao(t, pool, f.Cuidadoras[0])
	loginB, _ := abrirSessao(t, pool, f.Cuidadoras[1])
	caminho := "/api/dispositivos/" + uuid.NewString()
	conferirStatus(t, pedir(h, "PUT", caminho, loginA, corpoDe("token-a")), 204)

	conferirErro(t, pedir(h, "DELETE", caminho, loginB, ""), 404, "nao_encontrado", "")
	donoDe(t, pool, "token-a")
	conferirStatus(t, pedir(h, "DELETE", caminho, loginA, ""), 204)
	conferirErro(t, pedir(h, "DELETE", caminho, loginA, ""), 404, "nao_encontrado", "")
	conferirErro(t, pedir(h, "DELETE", "/api/dispositivos/abc", loginA, ""), 404, "nao_encontrado", "")
}

// O mesmo token chegando duas vezes ao mesmo tempo não vira erro 500.
func TestGravacaoSimultanea(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(pool)
	login, _ := abrirSessao(t, pool, f.Responsavel)
	const rodadas = 30
	for rodada := range rodadas {
		var turma sync.WaitGroup
		var status [2]int
		for i := range 2 {
			turma.Go(func() {
				status[i] = pedir(h, "PUT", "/api/dispositivos/"+uuid.NewString(), login, corpoDe(fmt.Sprint("token-", rodada))).Code
			})
		}
		turma.Wait()
		if status != [2]int{204, 204} {
			t.Fatalf("rodada %d: %v", rodada, status)
		}
	}
	if n := contar(t, pool, `SELECT count(*) FROM dispositivos`); n != rodadas {
		t.Fatalf("aparelhos = %d, esperado %d", n, rodadas)
	}
}

func TestRotasExigemSessao(t *testing.T) {
	rotas := Rotas(nil)
	if len(rotas) != 2 {
		t.Fatalf("rotas = %d", len(rotas))
	}
	for _, r := range rotas {
		if r.Publica || !slices.Equal(r.Papeis, []string{web.Logado}) {
			t.Errorf("%s %s sem web.Logado", r.Metodo, r.Padrao)
		}
	}
}

// O id do aparelho fica salvo depois da saída, e o provedor pode ter trocado o token.
func TestAparelhoDeQuemSaiuMudaDeDono(t *testing.T) {
	for nome, encerrar := range map[string]string{
		"revogada": `UPDATE sessoes SET revogada_em = now() WHERE id = $1`,
		"vencida":  `UPDATE sessoes SET criada_em = now() - interval '2 days', expira_em = now() - interval '1 day' WHERE id = $1`,
	} {
		t.Run(nome, func(t *testing.T) {
			pool := testebanco.Novo(t)
			f := testebanco.Familia(t, pool)
			h := api(pool)
			loginA, sessaoA := abrirSessao(t, pool, f.Cuidadoras[0])
			loginB, _ := abrirSessao(t, pool, f.Cuidadoras[1])
			caminho := "/api/dispositivos/" + uuid.NewString()
			conferirStatus(t, pedir(h, "PUT", caminho, loginA, corpoDe("token-1")), 204)
			executar(t, pool, encerrar, sessaoA)
			conferirStatus(t, pedir(h, "PUT", caminho, loginB, corpoDe("token-2")), 204)
			if dono, _ := donoDe(t, pool, "token-2"); dono != f.Cuidadoras[1] {
				t.Fatal("o aparelho ficou com quem saiu")
			}
		})
	}
}

// RF-11: o lembrete que ficou na fila durante uma parada não sai atrasado. Os
// outros avisos seguem valendo.
func TestLembreteVencidoNaoSai(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	_, sessao := abrirSessao(t, pool, f.Responsavel)
	executar(t, pool, `INSERT INTO dispositivos (id, usuario_id, sessao_id, token, plataforma)
		VALUES (gen_random_uuid(), $1, $2, 'token-ficticio', 'android')`, f.Responsavel, sessao)
	for _, tipo := range []push.Tipo{push.TipoLembreteDose, push.TipoDoseSemRegistro} {
		enfileirar(t, pool, Aviso{Paciente: f.Paciente, Tipo: tipo, Assunto: "velho", Para: Responsaveis})
	}
	executar(t, pool, `UPDATE notificacoes SET criada_em = now() - interval '16 minutes'`)
	enfileirar(t, pool, Aviso{Paciente: f.Paciente, Tipo: push.TipoLembreteDose, Assunto: "novo", Para: Responsaveis})
	if n := despachar(t, pool, push.Mudo{}); n != 2 {
		t.Errorf("saíram %d avisos, esperado o atraso velho e o lembrete novo", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE enviada_em IS NULL AND tipo = 'lembrete_dose' AND chave LIKE '%velho'`); n != 1 {
		t.Error("o lembrete vencido saiu")
	}
}

// O aviso que esgotou as tentativas, ou o lembrete que venceu, sai do índice da
// fila. A linha fica: a chave dela impede o aviso repetido.
func TestAvisoMortoSaiDaFila(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	esgotado := Aviso{Paciente: f.Paciente, Tipo: push.TipoDoseSemRegistro, Assunto: "esgotado", Para: Responsaveis}
	vencido := Aviso{Paciente: f.Paciente, Tipo: push.TipoLembreteDose, Assunto: "vencido", Para: Responsaveis}
	enfileirar(t, pool, esgotado)
	enfileirar(t, pool, vencido)
	executar(t, pool, `UPDATE notificacoes SET criada_em = now() - interval '16 minutes' WHERE tipo = 'lembrete_dose'`)
	const naFila = `SELECT count(*) FROM notificacoes WHERE enviada_em IS NULL AND proxima_em < 'infinity'`

	// Sem aparelho, cada despacho gasta uma tentativa. Antes da quinta o aviso espera.
	for i := range maximoDeTentativas {
		if n := contar(t, pool, naFila+` AND tipo <> 'lembrete_dose'`); n != 1 {
			t.Fatalf("depois de %d tentativas: %d avisos na fila, esperado 1", i, n)
		}
		executar(t, pool, `UPDATE notificacoes SET proxima_em = now() - interval '1 second' WHERE proxima_em < 'infinity'`)
		despachar(t, pool, push.Mudo{})
	}
	// A última espera acaba, e o despacho seguinte tira o aviso da fila.
	executar(t, pool, `UPDATE notificacoes SET proxima_em = now() - interval '1 second' WHERE proxima_em < 'infinity'`)
	despachar(t, pool, push.Mudo{})
	if n := contar(t, pool, naFila); n != 0 {
		t.Errorf("%d avisos mortos ainda na fila", n)
	}
	enfileirar(t, pool, esgotado)
	enfileirar(t, pool, vencido)
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE enviada_em IS NULL`); n != 2 {
		t.Errorf("linhas = %d, esperadas as 2 de antes", n)
	}
}
