package agendador

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

const nomeDoRemedio = "Remédio Sigiloso"

var saoPaulo = func() *time.Location {
	fuso, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		panic(err)
	}
	return fuso
}()

// em é uma hora do dia 2026-03-02+n em São Paulo.
func em(n, hora, minuto int) time.Time {
	return time.Date(2026, time.March, 2+n, hora, minuto, 0, 0, saoPaulo)
}

// cenario é uma família com um remédio e um agendador de relógio controlado. O
// plantão segue a hora do banco, então ele não depende desse relógio.
type cenario struct {
	testebanco.FamiliaFicticia
	t       *testing.T
	pool    *pgxpool.Pool
	remedio uuid.UUID
	agora   time.Time
	ag      *Agendador
}

func novoCenario(t *testing.T) *cenario {
	t.Helper()
	return cenarioEm(t, testebanco.Novo(t))
}

func cenarioEm(t *testing.T, pool *pgxpool.Pool) *cenario {
	t.Helper()
	c := &cenario{FamiliaFicticia: testebanco.Familia(t, pool), t: t, pool: pool, remedio: uuid.New()}
	c.ag = Novo(pool, push.Mudo{}, func() time.Time { return c.agora })
	c.executar(`INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, $3, 'ml', 'oral', 30, false, 10)`, c.remedio, c.Paciente, nomeDoRemedio)
	return c
}

func (c *cenario) executar(sql string, args ...any) {
	c.t.Helper()
	if _, err := c.pool.Exec(context.Background(), sql, args...); err != nil {
		c.t.Fatal(err)
	}
}

// fixa grava uma prescrição diária que vale desde o dia zero.
func (c *cenario) fixa(horarios ...string) uuid.UUID {
	c.t.Helper()
	return c.fixaDesde(em(0, 0, 0), horarios...)
}

// fixaDesde grava uma prescrição diária criada em `criada`, e que vale desde esse dia. A
// hora importa: a parada tira da lista só a prescrição que nasceu antes dela.
func (c *cenario) fixaDesde(criada time.Time, horarios ...string) uuid.UUID {
	c.t.Helper()
	id := uuid.New()
	c.executar(`INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id, criada_em)
		VALUES ($1, $2, $3, $1, 'fixa', 0.5, $4, $5, $6, $7)`,
		id, c.Paciente, c.remedio, horarios, diaCivil(criada, saoPaulo), c.Responsavel, criada)
	return id
}

func (c *cenario) relatar(prescricao uuid.UUID, prevista, gravado time.Time, resultado string) uuid.UUID {
	c.t.Helper()
	id := uuid.New()
	c.executar(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, gravado_em, dia, remedio_id, prescricao_id,
			prevista_para, resultado, quantidade)
		VALUES ($1, $2, 'dose', $3, $4, $4, $5, $6, $7, $8, $9, CASE WHEN $9 = 'dada' THEN 0.5 END)`,
		id, c.Paciente, c.Cuidadoras[0], gravado, gravado.In(saoPaulo).Format(time.DateOnly), c.remedio, prescricao, prevista, resultado)
	return id
}

// plantao abre o plantão da cuidadora há `horas` horas, pela hora do banco.
func (c *cenario) plantao(cuidadora uuid.UUID, horas int) {
	c.t.Helper()
	c.executar(`INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, now() - make_interval(hours => $3))`,
		c.Paciente, cuidadora, horas)
}

func (c *cenario) passo(agora time.Time) {
	c.t.Helper()
	c.agora = agora
	if err := c.ag.Passo(c.t.Context()); err != nil {
		c.t.Fatal(err)
	}
}

// conferir compara quem está na fila com aquele tipo de aviso, uma vez por linha.
func (c *cenario) conferir(tipo push.Tipo, esperados ...uuid.UUID) {
	c.t.Helper()
	linhas, err := c.pool.Query(context.Background(),
		`SELECT destinatario_id FROM notificacoes WHERE paciente_id = $1 AND tipo = $2`, c.Paciente, string(tipo))
	if err != nil {
		c.t.Fatal(err)
	}
	obtidos, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		c.t.Fatal(err)
	}
	porTexto := func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) }
	esperados = slices.Clone(esperados)
	slices.SortFunc(obtidos, porTexto)
	slices.SortFunc(esperados, porTexto)
	if !slices.Equal(obtidos, esperados) {
		c.t.Errorf("%s para %v, esperado %v", tipo, obtidos, esperados)
	}
}

func (c *cenario) conferirNenhum() {
	c.t.Helper()
	for _, tipo := range push.Tipos() {
		c.conferir(tipo)
	}
}

func TestLembretePlantao(t *testing.T) { // RF-11
	c := novoCenario(t)
	c.fixa("08:00")
	c.plantao(c.Cuidadoras[1], 1)
	c.passo(em(0, 7, 59))
	c.conferirNenhum()
	c.passo(em(0, 8, 0))
	c.passo(em(0, 8, 14))
	c.conferir(push.TipoLembreteDose, c.Cuidadoras[1])
	c.conferir(push.TipoDoseAtrasada)
	c.conferir(push.TipoDoseSemRegistro)
}

func TestLembreteSemPlantao(t *testing.T) { // RF-11
	c := novoCenario(t)
	c.fixa("08:00")
	c.passo(em(0, 8, 0))
	c.conferir(push.TipoLembreteDose, c.Cuidadoras[:]...)
}

func TestLembretePlantaoVencido(t *testing.T) { // RF-11: com 24 horas o plantão já não conta
	c := novoCenario(t)
	c.fixa("08:00")
	c.plantao(c.Cuidadoras[1], 25)
	c.passo(em(0, 8, 0))
	c.conferir(push.TipoLembreteDose, c.Cuidadoras[:]...)
}

func TestQuinzeMinutos(t *testing.T) { // RF-28
	c := novoCenario(t)
	c.fixa("08:00")
	c.plantao(c.Cuidadoras[1], 1)
	c.passo(em(0, 8, 14))
	c.conferir(push.TipoDoseAtrasada)
	for minuto := 15; minuto < 30; minuto++ {
		c.passo(em(0, 8, minuto))
	}
	c.conferir(push.TipoDoseAtrasada, c.Cuidadoras[:]...)
	c.conferir(push.TipoLembreteDose, c.Cuidadoras[1])
	c.conferir(push.TipoDoseSemRegistro)
}

func TestTrintaMinutos(t *testing.T) { // RF-10
	c := novoCenario(t)
	c.fixa("08:00")
	c.passo(em(0, 8, 29))
	c.conferir(push.TipoDoseSemRegistro)
	for minuto := 30; minuto < 40; minuto++ {
		c.passo(em(0, 8, minuto))
	}
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

func TestCadaDoseAvisa(t *testing.T) { // RF-10: a dose seguinte, e a do dia seguinte, também avisam
	c := novoCenario(t)
	c.fixa("08:00", "12:00")
	c.passo(em(0, 8, 30))
	c.passo(em(0, 12, 30))
	c.passo(em(1, 8, 30))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel, c.Responsavel, c.Responsavel)
}

// Dois remédios no mesmo horário dão um aviso só, e dar um deles não cala o outro.
func TestMesmoHorarioUmAviso(t *testing.T) {
	c := novoCenario(t)
	primeira := c.fixa("08:00")
	c.fixa("08:00")
	c.passo(em(0, 8, 0))
	c.conferir(push.TipoLembreteDose, c.Cuidadoras[:]...)
	c.relatar(primeira, em(0, 8, 0), em(0, 8, 5), "dada")
	c.passo(em(0, 8, 15))
	c.conferir(push.TipoDoseAtrasada, c.Cuidadoras[:]...)
	c.passo(em(0, 8, 30))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

// RF-10: a dose anulada por engano avisa, mesmo que outra do horário já tenha avisado.
func TestAnuladaAvisaNoMesmoHorario(t *testing.T) {
	c := novoCenario(t)
	c.fixa("08:00")
	outra := c.fixa("08:00")
	r := c.relatar(outra, em(0, 8, 0), em(0, 8, 5), "dada")
	c.passo(em(0, 8, 30))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
	c.executar(`UPDATE registros SET anulado_em = $2, anulado_por = $3, anulado_motivo = 'Engano' WHERE id = $1`, r, em(0, 9, 5), c.Responsavel)
	c.passo(em(0, 9, 6))
	c.passo(em(0, 9, 7))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel, c.Responsavel)
}

func TestRecusadaNaoAvisa(t *testing.T) { // RF-10: recusa e dose não dada contam como registro
	for _, resultado := range []string{"dada", "recusada", "nao_dada"} {
		t.Run(resultado, func(t *testing.T) {
			c := novoCenario(t)
			p := c.fixa("08:00")
			c.relatar(p, em(0, 8, 0), em(0, 7, 58), resultado)
			for _, minuto := range []int{0, 15, 30, 59} {
				c.passo(em(0, 8, minuto))
			}
			c.conferirNenhum()
		})
	}
}

func TestAnuladaVoltaAAvisar(t *testing.T) { // RF-10: relato anulado não conta como registro
	c := novoCenario(t)
	p := c.fixa("08:00")
	r := c.relatar(p, em(0, 8, 0), em(0, 8, 5), "dada")
	c.passo(em(0, 9, 0))
	c.conferirNenhum()
	c.executar(`UPDATE registros SET anulado_em = $2, anulado_por = $3, anulado_motivo = 'Engano' WHERE id = $1`, r, em(0, 9, 5), c.Responsavel)
	c.passo(em(0, 9, 6))
	c.conferir(push.TipoDoseAtrasada, c.Cuidadoras[:]...)
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

func TestConferirAntesAvisa(t *testing.T) { // RF-32: a dose a conferir ainda não foi dada
	c := novoCenario(t)
	antiga := c.fixa("06:00")
	c.executar(`UPDATE prescricoes SET encerrada_em = $2 WHERE id = $1`, antiga, em(0, 7, 0))
	c.fixa("08:00")
	c.relatar(antiga, em(0, 6, 0), em(0, 7, 30), "dada") // chegou depois da troca
	c.passo(em(0, 8, 0))
	c.conferir(push.TipoLembreteDose, c.Cuidadoras[:]...)
	c.passo(em(0, 8, 30))
	c.conferir(push.TipoDoseAtrasada, c.Cuidadoras[:]...)
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

func TestViradaDoDia(t *testing.T) { // RF-10, RF-11 e RF-28: a dose das 23h50 ainda avisa no dia seguinte
	c := novoCenario(t)
	c.fixa("23:50")
	c.passo(em(1, 0, 4))
	c.conferir(push.TipoLembreteDose, c.Cuidadoras[:]...)
	c.conferir(push.TipoDoseAtrasada)
	c.passo(em(1, 0, 5))
	c.conferir(push.TipoDoseAtrasada, c.Cuidadoras[:]...)
	c.conferir(push.TipoDoseSemRegistro)
	c.passo(em(1, 0, 20))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

func TestDiaNoFusoDoPaciente(t *testing.T) {
	c := novoCenario(t)
	c.fixa("23:00")
	// Em São Paulo é 22h do dia 1, e em UTC já é o dia 2. A dose do dia 0 tem 23 horas.
	c.passo(em(1, 22, 0))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

func TestDepoisDeParada(t *testing.T) { // RF-10 e RF-28 valem depois da parada, e o lembrete não
	c := novoCenario(t)
	c.fixa("08:00")
	c.passo(em(0, 10, 0))
	c.conferir(push.TipoLembreteDose)
	c.conferir(push.TipoDoseAtrasada, c.Cuidadoras[:]...)
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

func TestLimiteDe24Horas(t *testing.T) {
	c := novoCenario(t)
	c.fixa("08:00", "09:00")
	c.passo(em(1, 7, 59))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel, c.Responsavel)
	c.executar(`DELETE FROM notificacoes`)
	// Agora só a das 9h da véspera está nas últimas 24 horas.
	c.passo(em(1, 8, 1))
	c.conferir(push.TipoDoseSemRegistro, c.Responsavel)
}

// tresFamilias devolve as famílias na ordem em que o passo as visita.
func tresFamilias(t *testing.T) []*cenario {
	t.Helper()
	pool := testebanco.Novo(t)
	familias := []*cenario{cenarioEm(t, pool), cenarioEm(t, pool), cenarioEm(t, pool)}
	for _, c := range familias {
		c.fixa("08:00")
	}
	slices.SortFunc(familias, func(a, b *cenario) int { return bytes.Compare(a.Paciente[:], b.Paciente[:]) })
	return familias
}

func TestErroNumPaciente(t *testing.T) {
	f := tresFamilias(t)
	f[0].executar(`UPDATE pacientes SET fuso = 'Fuso/Inexistente' WHERE id = $1`, f[0].Paciente)
	f[0].agora = em(0, 8, 0)
	if err := f[0].ag.Passo(t.Context()); err == nil {
		t.Error("o passo escondeu a falha")
	}
	f[0].conferirNenhum()
	for _, c := range f[1:] {
		c.conferir(push.TipoLembreteDose, c.Cuidadoras[:]...)
	}
}

func TestPanicoNumPaciente(t *testing.T) {
	saida := capturarLog(t)
	f := tresFamilias(t)
	ag := f[0].ag
	f[0].agora = em(0, 8, 0)
	ag.urgentes = append([]rotina{{"quebrada", func(_ context.Context, _ pgx.Tx, p paciente, _ time.Time) error {
		if p.id == f[0].Paciente {
			panic(nomeDoRemedio)
		}
		return nil
	}}}, ag.urgentes...)
	if err := ag.Passo(t.Context()); !errors.Is(err, errPanico) {
		t.Errorf("erro = %v, esperado %v", err, errPanico)
	}
	// O pânico não derruba nem a rotina seguinte do mesmo paciente.
	for _, c := range f {
		c.conferir(push.TipoLembreteDose, c.Cuidadoras[:]...)
	}
	if log := saida(); !strings.Contains(log, "quebrada") || strings.Contains(log, nomeDoRemedio) {
		t.Errorf("log = %s", log)
	}
}

// capturarLog troca o log padrão até o fim do teste. Leia só com o laço parado.
func capturarLog(t *testing.T) func() string {
	t.Helper()
	var buf bytes.Buffer
	anterior := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(anterior) })
	return buf.String
}

func TestIniciarEnviaEPara(t *testing.T) {
	saida := capturarLog(t)
	c := novoCenario(t)
	c.fixa("08:00")
	c.agora = em(0, 8, 0)
	c.executar(`WITH s AS (INSERT INTO sessoes (usuario_id, token_hash, expira_em)
			VALUES ($1, '\x01', now() + interval '1 day') RETURNING id)
		INSERT INTO dispositivos (id, usuario_id, sessao_id, token, plataforma) SELECT $2, $1, id, 'aparelho-1', 'android' FROM s`,
		c.Cuidadoras[0], uuid.New())

	emissor := &push.Falso{}
	ag := Novo(c.pool, emissor, func() time.Time { return c.agora })
	ag.entrePassos, ag.entreDespachos = 10*time.Millisecond, 10*time.Millisecond
	var passos atomic.Int32
	ag.rotinas = append(ag.rotinas, rotina{"quebrada", func(context.Context, pgx.Tx, paciente, time.Time) error {
		passos.Add(1)
		panic("sempre")
	}})

	ctx, cancelar := context.WithCancel(t.Context())
	defer cancelar()
	parou := make(chan struct{})
	go func() { defer close(parou); ag.Iniciar(ctx) }()
	limite := time.Now().Add(20 * time.Second)
	for (len(emissor.Envios()) == 0 || passos.Load() < 3) && time.Now().Before(limite) {
		time.Sleep(10 * time.Millisecond)
	}
	cancelar()
	select {
	case <-parou:
	case <-time.After(10 * time.Second):
		t.Fatal("o agendador não parou com o contexto")
	}
	if envios := emissor.Envios(); len(envios) != 1 || envios[0].Tipo != push.TipoLembreteDose {
		t.Errorf("envios = %v, esperado um lembrete", envios)
	}
	if n := passos.Load(); n < 3 {
		t.Errorf("o laço deu %d voltas, e o pânico o derrubou", n)
	}
	for _, proibido := range []string{nomeDoRemedio, "Fictíci", "Cuidadora Um"} {
		if strings.Contains(saida(), proibido) {
			t.Errorf("o log leva %q", proibido)
		}
	}
}

func TestContextoAcabado(t *testing.T) { // parar não é falha de paciente, e não enche o log
	saida := capturarLog(t)
	f := tresFamilias(t)
	ctx, cancelar := context.WithCancel(t.Context())
	voltas := 0
	f[0].agora = em(0, 8, 0)
	f[0].ag.urgentes = []rotina{{"para", func(ctx context.Context, _ pgx.Tx, _ paciente, _ time.Time) error {
		voltas++
		cancelar()
		return ctx.Err()
	}}}
	if err := f[0].ag.Passo(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("erro = %v, esperado %v", err, context.Canceled)
	}
	if voltas != 1 || saida() != "" {
		t.Errorf("voltas = %d, log = %s", voltas, saida())
	}
}
