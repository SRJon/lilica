package prescricao

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

var saoPaulo = func() *time.Location {
	fuso, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		panic(err)
	}
	return fuso
}()

// em é uma hora do dia 2026-03-02+n em São Paulo. O dia zero é segunda-feira.
func em(n, hora, minuto int) time.Time {
	return time.Date(2026, time.March, 2+n, hora, minuto, 0, 0, saoPaulo)
}

// cenario é uma família com um remédio sem prescrição.
type cenario struct {
	testebanco.FamiliaFicticia
	pool    *pgxpool.Pool
	remedio uuid.UUID
}

func novoCenario(t *testing.T) cenario {
	t.Helper()
	return cenarioEm(t, testebanco.Novo(t))
}

func cenarioEm(t *testing.T, pool *pgxpool.Pool) cenario {
	t.Helper()
	c := cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool}
	c.remedio = c.outroRemedio(t)
	return c
}

func (c cenario) outroRemedio(t *testing.T) uuid.UUID {
	t.Helper()
	return c.remedioChamado(t, "Remédio fictício")
}

func (c cenario) remedioChamado(t *testing.T, nome string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	_, err := c.pool.Exec(t.Context(), `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, $3, 'comprimido', 'oral', 30, false, 10)`, id, c.Paciente, nome)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func (c cenario) responsavel() acesso.Membro {
	return acesso.Membro{Usuario: c.Responsavel, Paciente: c.Paciente, Papel: "responsavel", Fuso: saoPaulo}
}

func fixa(quantidade string, horarios ...string) regra {
	q := decimal.RequireFromString(quantidade)
	return regra{Tipo: agenda.Fixa, Quantidade: &q, Horarios: horarios}
}

func (c cenario) criar(t *testing.T, quando time.Time, r regra) uuid.UUID {
	t.Helper()
	id := uuid.New()
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		_, _, err := criar(t.Context(), tx, c.responsavel(), c.remedio, entradaNova{ID: id, regra: r}, func() time.Time { return quando })
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func (c cenario) tentarTrocar(ctx context.Context, quando time.Time, atual uuid.UUID, tr troca) (repository.PrescricaoLerRow, error) {
	var l repository.PrescricaoLerRow
	err := banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) (err error) {
		l, _, err = trocar(ctx, tx, c.responsavel(), atual, tr, func() time.Time { return quando })
		return err
	})
	return l, err
}

func (c cenario) trocar(t *testing.T, quando time.Time, atual uuid.UUID, tr troca) uuid.UUID {
	t.Helper()
	l, err := c.tentarTrocar(t.Context(), quando, atual, tr)
	if err != nil {
		t.Fatal(err)
	}
	return l.Prescricao.ID
}

func valeAmanha(r regra) troca {
	nao := false
	return entradaDaTroca{ID: uuid.New(), Motivo: "Médico alterou", ComecarAgora: &nao, regra: r}.troca()
}

func comecaAgora(r regra, hoje ...string) troca {
	sim := true
	return entradaDaTroca{ID: uuid.New(), Motivo: "Médico alterou", ComecarAgora: &sim, HorariosPrimeiroDia: append([]string{}, hoje...), regra: r}.troca()
}

func volta() troca { return entradaDaVolta{ID: uuid.New(), Motivo: "Alteração errada"}.troca() }

// conferirDoses compara as doses do dia, no formato `HH:MM=quantidade`.
func (c cenario) conferirDoses(t *testing.T, quando time.Time, esperadas ...string) {
	t.Helper()
	obtidas := []string{}
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		doses, err := dose.DoDia(t.Context(), tx, c.responsavel(), diaCivil(quando, saoPaulo), quando)
		for _, d := range doses {
			if d.Remedio == c.remedio {
				obtidas = append(obtidas, d.PrevistaPara.In(saoPaulo).Format("15:04")+"="+d.Quantidade.String())
			}
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(obtidas)
	if !slices.Equal(obtidas, esperadas) {
		t.Errorf("doses de %s = %v, esperado %v", quando.Format(time.DateOnly), obtidas, esperadas)
	}
}

func (c cenario) contar(t *testing.T, sql string) int {
	t.Helper()
	var n int
	if err := c.pool.QueryRow(t.Context(), sql, c.Paciente).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func (c cenario) prescricoes(t *testing.T) int {
	t.Helper()
	return c.contar(t, `SELECT count(*) FROM prescricoes WHERE paciente_id = $1`)
}

func conferirFalha(t *testing.T, err error, codigo string) {
	t.Helper()
	if err == nil || err.Error() != codigo {
		t.Fatalf("erro = %v, esperado %s", err, codigo)
	}
}

// RF-19
func TestPrimeiraNoMeioDoDia(t *testing.T) {
	pool := testebanco.Novo(t)
	casos := map[string]struct {
		quando time.Time
		hoje   []string
	}{
		"às 14h":                     {em(0, 14, 0), []string{"20:00=1"}},
		"na hora exata da dose":      {em(0, 20, 0), []string{"20:00=1"}},
		"depois da última":           {em(0, 20, 1), nil},
		"23h59, já amanhã em UTC":    {em(0, 23, 59), nil},
		"meia-noite, com o dia todo": {em(0, 0, 0), []string{"08:00=1", "20:00=1"}},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			c.criar(t, caso.quando, fixa("1", "08:00", "20:00"))
			c.conferirDoses(t, em(-1, 12, 0))
			c.conferirDoses(t, em(0, 12, 0), caso.hoje...)
			c.conferirDoses(t, em(1, 12, 0), "08:00=1", "20:00=1")
		})
	}
}

// RF-19: a dose dada às 8h continua sendo da antiga, e não volta como pendente.
func TestValeAmanha(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, em(-3, 7, 0), fixa("1", "08:00", "20:00"))
	c.trocar(t, em(0, 8, 30), antiga, valeAmanha(fixa("0.5", "09:00", "21:00")))
	c.conferirDoses(t, em(0, 12, 0), "08:00=1", "20:00=1")
	c.conferirDoses(t, em(1, 12, 0), "09:00=0.5", "21:00=0.5")
	c.conferirDoses(t, em(30, 12, 0), "09:00=0.5", "21:00=0.5")
}

// RF-19: o dia da troca é o do paciente, e não o de UTC.
func TestTrocaPertoDaMeiaNoite(t *testing.T) {
	pool := testebanco.Novo(t)
	antes, depois := []string{"08:00=1", "20:00=1"}, []string{"08:00=2", "20:00=2"}
	casos := []struct {
		nome   string
		quando time.Time
		troca  troca
		dias   [3][]string // do dia 0 ao dia 2
	}{
		{"comum às 23h59", em(0, 23, 59), valeAmanha(fixa("2", "08:00", "20:00")), [3][]string{antes, depois, depois}},
		{"comum à 0h", em(1, 0, 0), valeAmanha(fixa("2", "08:00", "20:00")), [3][]string{antes, antes, depois}},
		{"agora às 23h59", em(0, 23, 59), comecaAgora(fixa("2", "08:00", "20:00")), [3][]string{nil, depois, depois}},
		{"agora à 0h", em(1, 0, 0), comecaAgora(fixa("2", "08:00", "20:00"), "20:00"), [3][]string{antes, {"20:00=2"}, depois}},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			antiga := c.criar(t, em(-3, 7, 0), fixa("1", "08:00", "20:00"))
			c.trocar(t, caso.quando, antiga, caso.troca)
			for n, esperadas := range caso.dias {
				c.conferirDoses(t, em(n, 12, 0), esperadas...)
			}
		})
	}
}

// RF-19: quem esperou a trava na virada do dia usa a hora em que a obteve.
func TestRelogioDepoisDaTrava(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, em(-3, 7, 0), fixa("1", "08:00"))
	dona, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dona.Rollback(context.Background()) }()
	if _, err := dona.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE`, c.remedio); err != nil {
		t.Fatal(err)
	}
	var trava sync.Mutex
	lido := false
	var erro error
	var espera sync.WaitGroup
	espera.Go(func() {
		erro = banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
			_, _, err := trocar(t.Context(), tx, c.responsavel(), antiga, valeAmanha(fixa("2", "08:00")), func() time.Time {
				trava.Lock()
				defer trava.Unlock()
				lido = true
				return em(1, 0, 0)
			})
			return err
		})
	})
	c.esperarTravas(t, 1)
	trava.Lock()
	antecipado := lido
	trava.Unlock()
	if err := dona.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	if erro != nil {
		t.Fatal(erro)
	}
	if antecipado {
		t.Fatal("a hora foi lida antes da trava")
	}
	if !lido {
		t.Fatal("a hora não veio do relógio")
	}
}

// RF-19
func TestComecarAgora(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, em(-3, 7, 0), fixa("1", "08:00", "20:00"))
	segunda := c.trocar(t, em(0, 8, 30), antiga, comecaAgora(fixa("0.5", "08:00", "14:00", "20:00"), "20:00"))
	c.conferirDoses(t, em(0, 12, 0), "20:00=0.5")
	c.conferirDoses(t, em(1, 12, 0), "08:00=0.5", "14:00=0.5", "20:00=0.5")

	// Lista vazia deixa hoje sem outra dose.
	c.trocar(t, em(0, 9, 0), segunda, comecaAgora(fixa("3", "08:00")))
	c.conferirDoses(t, em(0, 12, 0))
	c.conferirDoses(t, em(1, 12, 0), "08:00=3")
}

// RF-19: a primeira troca deixou a antiga valendo hoje. A segunda, com
// `comecar_agora`, precisa parar as duas, ou o dia teria dose dupla.
func TestComecarAgoraDepoisDeTrocaComum(t *testing.T) {
	c := novoCenario(t)
	primeira := c.criar(t, em(-3, 7, 0), fixa("1", "08:00", "20:00"))
	segunda := c.trocar(t, em(0, 9, 0), primeira, valeAmanha(fixa("2", "08:00", "20:00")))
	c.trocar(t, em(0, 10, 0), segunda, comecaAgora(fixa("3", "08:00", "20:00"), "20:00"))
	c.conferirDoses(t, em(0, 12, 0), "20:00=3")
	c.conferirDoses(t, em(1, 12, 0), "08:00=3", "20:00=3")
	if n := c.contar(t, `SELECT count(*) FROM prescricoes WHERE paciente_id = $1 AND encerrada_em IS NOT NULL`); n != 2 {
		t.Fatalf("encerradas = %d, esperado 2", n)
	}
}

// RF-19: `horarios_primeiro_dia` por tipo e por `comecar_agora`.
func TestHorariosPrimeiroDiaObrigatorio(t *testing.T) {
	c := novoCenario(t)
	h := api(t, c.pool)
	corpos := map[string]string{
		"fixa":          `"tipo":"fixa","quantidade":"1","horarios":["08:00","20:00"]`,
		"variavel":      `"tipo":"variavel","horarios":["08:00","20:00"],"orientacao":"Tabela","referencia_dia":"20"`,
		"se_necessario": `"tipo":"se_necessario","quantidade":"1","intervalo_minimo_min":60,"maximo_dia":4`,
	}
	casos := []struct {
		tipo, extra string
		status      int
	}{
		{"fixa", `"comecar_agora":true`, 422},
		{"variavel", `"comecar_agora":true`, 422},
		{"se_necessario", `"comecar_agora":true`, 201},
		{"fixa", `"comecar_agora":true,"horarios_primeiro_dia":[]`, 201},
		{"variavel", `"comecar_agora":true,"horarios_primeiro_dia":["20:00"]`, 201},
		{"fixa", `"comecar_agora":false,"horarios_primeiro_dia":["20:00"]`, 422},
		{"fixa", `"comecar_agora":false,"horarios_primeiro_dia":[]`, 422},
		{"se_necessario", `"comecar_agora":true,"horarios_primeiro_dia":[]`, 422},
		{"fixa", `"comecar_agora":true,"horarios_primeiro_dia":["20:00","20:00"]`, 422},
	}
	for _, caso := range casos {
		t.Run(caso.tipo+" "+caso.extra, func(t *testing.T) {
			c := c
			c.remedio = c.outroRemedio(t)
			antiga := c.criar(t, time.Now(), fixa("1", "08:00"))
			corpo := fmt.Sprintf(`{"id":%q,"motivo":"Médico alterou",%s,%s}`, uuid.NewString(), caso.extra, corpos[caso.tipo])
			w := c.pedir(t, h, c.Responsavel, "/prescricoes/"+antiga.String()+"/alterar", corpo)
			if caso.status == 422 {
				conferirErro(t, w, 422, "entrada_invalida", "horarios_primeiro_dia")
				return
			}
			if w.Code != caso.status {
				t.Fatalf("resposta = %d %s, esperado %d", w.Code, w.Body, caso.status)
			}
		})
	}
	w := c.pedir(t, h, c.Responsavel, "/prescricoes/"+c.criar(t, time.Now(), fixa("1", "08:00")).String()+"/alterar",
		fmt.Sprintf(`{"id":%q,"motivo":"Médico alterou",%s}`, uuid.NewString(), corpos["fixa"]))
	conferirErro(t, w, 422, "entrada_invalida", "comecar_agora")
}

// RF-19
func TestHorarioForaDaPrescricao(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, time.Now(), fixa("1", "08:00"))
	corpo := fmt.Sprintf(`{"id":%q,"motivo":"Médico alterou","comecar_agora":true,"horarios_primeiro_dia":["21:00"],
		"tipo":"fixa","quantidade":"1","horarios":["08:00","20:00"]}`, uuid.NewString())
	w := c.pedir(t, api(t, c.pool), c.Responsavel, "/prescricoes/"+antiga.String()+"/alterar", corpo)
	conferirErro(t, w, 422, "entrada_invalida", "horarios_primeiro_dia")

	// Hoje é segunda, e a nova só vale na terça: a dose marcada sumiria calada.
	antiga = c.criar(t, em(-3, 7, 0), fixa("1", "08:00"))
	terca := int16(2)
	r := fixa("1", "08:00", "20:00")
	r.DiasSemana = []*int16{&terca}
	_, err := c.tentarTrocar(t.Context(), em(0, 9, 0), antiga, comecaAgora(r, "20:00"))
	conferirFalha(t, err, "entrada_invalida")
	c.trocar(t, em(0, 9, 0), antiga, comecaAgora(r))
}

// RF-19: a do meio não gera dose em dia nenhum.
func TestTrocaDaTroca(t *testing.T) {
	c := novoCenario(t)
	primeira := c.criar(t, em(-3, 7, 0), fixa("1", "08:00"))
	segunda := c.trocar(t, em(0, 9, 0), primeira, valeAmanha(fixa("2", "08:00")))
	c.trocar(t, em(0, 10, 0), segunda, valeAmanha(fixa("3", "08:00")))
	c.conferirDoses(t, em(0, 12, 0), "08:00=1")
	c.conferirDoses(t, em(1, 12, 0), "08:00=3")
	c.conferirDoses(t, em(2, 12, 0), "08:00=3")
}

// RF-19: com o relógio do paciente de volta ao dia anterior, a série toda recua.
func TestSerieRecuaComOFuso(t *testing.T) {
	c := novoCenario(t)
	primeira := c.criar(t, em(-3, 7, 0), fixa("1", "08:00"))
	segunda := c.trocar(t, em(1, 0, 10), primeira, valeAmanha(fixa("2", "08:00")))
	c.trocar(t, em(0, 23, 20), segunda, valeAmanha(fixa("3", "08:00")))
	c.conferirDoses(t, em(0, 12, 0), "08:00=1")
	c.conferirDoses(t, em(1, 12, 0), "08:00=3")
}

// RF-19
func TestDesatualizada(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, em(-3, 7, 0), fixa("1", "08:00"))
	c.trocar(t, em(0, 9, 0), antiga, valeAmanha(fixa("2", "08:00")))
	h := api(t, c.pool)
	w := c.pedir(t, h, c.Responsavel, "/prescricoes/"+antiga.String()+"/alterar", corpoDaTroca(uuid.New(), "Médico alterou"))
	conferirErro(t, w, 409, "prescricao_desatualizada", "")
	w = c.pedir(t, h, c.Responsavel, "/prescricoes/"+antiga.String()+"/voltar", corpoDaVolta(uuid.New()))
	conferirErro(t, w, 409, "prescricao_desatualizada", "")
	if n := c.prescricoes(t); n != 2 {
		t.Fatalf("prescrições = %d, esperado 2", n)
	}
}

// RF-19
func TestTrocaSimultanea(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, time.Now(), fixa("1", "08:00"))
	h := api(t, c.pool)
	// A trava segura as duas no mesmo ponto, depois da primeira leitura.
	dona, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dona.Rollback(context.Background()) }()
	if _, err := dona.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE`, c.remedio); err != nil {
		t.Fatal(err)
	}
	pedidos := []*http.Request{}
	for _, usuario := range []uuid.UUID{c.Responsavel, c.Cuidadoras[0]} {
		pedidos = append(pedidos, c.requisicao(t, usuario, "/prescricoes/"+antiga.String()+"/alterar", corpoDaTroca(uuid.New(), "Médico alterou")))
	}
	respostas := [2]*httptest.ResponseRecorder{httptest.NewRecorder(), httptest.NewRecorder()}
	var espera sync.WaitGroup
	for i, r := range pedidos {
		espera.Go(func() { h.ServeHTTP(respostas[i], r) })
	}
	c.esperarTravas(t, 2)
	if err := dona.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	codigos := []int{respostas[0].Code, respostas[1].Code}
	slices.Sort(codigos)
	if !slices.Equal(codigos, []int{201, 409}) {
		t.Fatalf("respostas = %v: %s %s", codigos, respostas[0].Body, respostas[1].Body)
	}
	if n := c.prescricoes(t); n != 2 {
		t.Fatalf("prescrições = %d, esperado 2", n)
	}
}

// esperarTravas volta quando `n` conexões estão paradas em trava.
func (c cenario) esperarTravas(t *testing.T, n int) {
	t.Helper()
	for range 500 {
		var paradas int
		err := c.pool.QueryRow(t.Context(), `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&paradas)
		if err != nil {
			t.Fatal(err)
		}
		if paradas >= n {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("menos de %d transações esperaram a trava", n)
}

// RF-34: a volta copia o que a pessoa informou e entra no histórico.
func TestVoltar(t *testing.T) {
	c := novoCenario(t)
	segunda, quarta := int16(1), int16(3)
	original := fixa("1.5", "08:00", "20:00")
	original.DiasSemana, original.Orientacao = []*int16{&segunda, &quarta}, "Com água"
	antiga := c.criar(t, em(0, 14, 0), original) // nasce com horarios_primeiro_dia
	atual := c.trocar(t, em(1, 9, 0), antiga, valeAmanha(fixa("9", "10:00")))
	c.trocar(t, em(1, 9, 5), atual, volta())
	c.conferirDoses(t, em(1, 12, 0)) // terça
	c.conferirDoses(t, em(2, 12, 0), "08:00=1.5", "20:00=1.5")
	c.conferirDoses(t, em(3, 12, 0))
	c.conferirDoses(t, em(7, 12, 0), "08:00=1.5", "20:00=1.5")

	var motivo, antigo, novo, orientacao string
	var item uuid.UUID
	err := c.pool.QueryRow(t.Context(), `SELECT motivo, item_id, valor_antigo->>'quantidade', valor_novo->>'quantidade', valor_novo->>'orientacao'
		FROM alteracoes WHERE paciente_id = $1 ORDER BY criada_em DESC LIMIT 1`, c.Paciente).Scan(&motivo, &item, &antigo, &novo, &orientacao)
	if err != nil {
		t.Fatal(err)
	}
	if motivo != "Alteração errada" || item != atual || antigo != "9" || novo != "1.5" || orientacao != "Com água" {
		t.Fatalf("histórico = %q %v %q %q %q", motivo, item, antigo, novo, orientacao)
	}
}

// RF-19: a volta copia também a variável e a só se necessário.
func TestVoltarOutrosTipos(t *testing.T) {
	c := novoCenario(t)
	referencia, quantidade := decimal.NewFromInt(20), decimal.NewFromInt(2)
	intervalo, maximo := int32(360), int32(4)
	for _, r := range []regra{
		{Tipo: agenda.Variavel, Horarios: []string{"08:00"}, Orientacao: "Tabela", ReferenciaDia: &referencia},
		{Tipo: agenda.SeNecessario, Quantidade: &quantidade, IntervaloMinimoMin: &intervalo, MaximoDia: &maximo},
	} {
		antiga := c.criar(t, em(0, 7, 0), r)
		atual := c.trocar(t, em(0, 9, 0), antiga, valeAmanha(fixa("9", "10:00")))
		l, err := c.tentarTrocar(t.Context(), em(0, 9, 5), atual, volta())
		if err != nil {
			t.Fatal(err)
		}
		obtida, err := agenda.DeLinha(l.Prescricao)
		if err != nil {
			t.Fatal(err)
		}
		if obtida.Tipo != r.Tipo || !obtida.Inicio.Equal(diaCivil(em(1, 0, 0), saoPaulo)) || l.Prescricao.Orientacao != r.Orientacao ||
			r.ReferenciaDia != nil && !obtida.ReferenciaDia.Equal(referencia) ||
			r.IntervaloMinimoMin != nil && (obtida.IntervaloMinimo != 6*time.Hour || obtida.MaximoDia != 4 || !obtida.Quantidade.Equal(quantidade)) {
			t.Errorf("a volta de %s = %+v", r.Tipo, obtida)
		}
	}
}

func TestVoltarSemAnterior(t *testing.T) {
	c := novoCenario(t)
	unica := c.criar(t, time.Now(), fixa("1", "08:00"))
	w := c.pedir(t, api(t, c.pool), c.Responsavel, "/prescricoes/"+unica.String()+"/voltar", corpoDaVolta(uuid.New()))
	conferirErro(t, w, 422, "entrada_invalida", "prescricao")
}

func TestVoltarSoResponsavel(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, time.Now(), fixa("1", "08:00"))
	atual := c.trocar(t, time.Now(), antiga, valeAmanha(fixa("2", "08:00")))
	h := api(t, c.pool)
	caminho := "/prescricoes/" + atual.String() + "/voltar"
	conferirErro(t, c.pedir(t, h, c.Cuidadoras[0], caminho, corpoDaVolta(uuid.New())), 403, "papel_insuficiente", "")
	if n := c.prescricoes(t); n != 2 {
		t.Fatalf("prescrições = %d, esperado 2", n)
	}
	if w := c.pedir(t, h, c.Responsavel, caminho, corpoDaVolta(uuid.New())); w.Code != 201 {
		t.Fatalf("resposta = %d %s, esperado 201", w.Code, w.Body)
	}
}

// RF-36
func TestVariavelSemReferencia(t *testing.T) {
	c := novoCenario(t)
	c.conferirCampos(t, map[string]any{"tipo": "variavel", "horarios": []string{"08:00"}, "orientacao": "Tabela", "referencia_dia": "20"},
		map[string]map[string]any{
			"referencia_dia": {"referencia_dia": nil}, "referencia_dia zero": {"referencia_dia": "0"},
			"orientacao": {"orientacao": nil}, "orientacao em branco": {"orientacao": " "},
			"horarios": {"horarios": nil}, "quantidade": {"quantidade": "1"},
			"intervalo_minimo_min": {"intervalo_minimo_min": 60}, "maximo_dia": {"maximo_dia": 4},
		})
}

func TestSoSeNecessario(t *testing.T) {
	c := novoCenario(t)
	c.conferirCampos(t, map[string]any{"tipo": "se_necessario", "quantidade": "20", "intervalo_minimo_min": 360, "maximo_dia": 4},
		map[string]map[string]any{
			"intervalo_minimo_min": {"intervalo_minimo_min": nil}, "intervalo_minimo_min zero": {"intervalo_minimo_min": 0},
			"maximo_dia": {"maximo_dia": nil}, "maximo_dia zero": {"maximo_dia": 0}, "quantidade": {"quantidade": nil},
			"horarios": {"horarios": []string{"08:00"}}, "horarios vazio": {"horarios": []string{}},
			"dias_semana": {"dias_semana": []int{1}}, "referencia_dia": {"referencia_dia": "2"},
		})
}

func TestFixa(t *testing.T) {
	c := novoCenario(t)
	c.conferirCampos(t, map[string]any{"tipo": "fixa", "quantidade": "1", "horarios": []string{"08:00", "20:00"}},
		map[string]map[string]any{
			"tipo": {"tipo": "outro"}, "tipo ausente": {"tipo": nil}, "id": {"id": uuid.Nil},
			"quantidade": {"quantidade": nil}, "quantidade zero": {"quantidade": "0"}, "quantidade negativa": {"quantidade": "-1"},
			"quantidade com quatro casas": {"quantidade": "0.0001"},
			"horarios":                    {"horarios": nil}, "horarios vazio": {"horarios": []string{}},
			"horarios repetido": {"horarios": []string{"08:00", "08:00"}}, "horarios sem zero": {"horarios": []string{"8:00"}},
			"horarios com nulo": {"horarios": []any{"08:00", nil}},
			"dias_semana vazio": {"dias_semana": []int{}}, "dias_semana repetido": {"dias_semana": []int{1, 1}},
			"dias_semana fora": {"dias_semana": []int{7}}, "dias_semana com nulo": {"dias_semana": []any{nil}},
			"orientacao longa": {"orientacao": strings.Repeat("a", 2001)}, "referencia_dia": {"referencia_dia": "2"},
			"intervalo_minimo_min": {"intervalo_minimo_min": 60}, "maximo_dia": {"maximo_dia": 4},
			"dose_sugerida": {"dose_sugerida": "1"},
		})
}

// conferirCampos aceita o corpo certo e recusa cada defeito. A primeira palavra
// do nome do caso é o campo esperado em `detalhe`. Valor nil tira o campo.
func (c cenario) conferirCampos(t *testing.T, certo map[string]any, defeitos map[string]map[string]any) {
	t.Helper()
	h := api(t, c.pool)
	caminho := "/remedios/" + c.remedio.String() + "/prescricoes"
	enviar := func(t *testing.T, troca map[string]any) *httptest.ResponseRecorder {
		corpo := maps.Clone(certo)
		corpo["id"] = uuid.New()
		maps.Copy(corpo, troca)
		maps.DeleteFunc(corpo, func(_ string, v any) bool { return v == nil })
		bruto, err := json.Marshal(corpo)
		if err != nil {
			t.Fatal(err)
		}
		return c.pedir(t, h, c.Responsavel, caminho, string(bruto))
	}
	for nome, defeito := range defeitos {
		t.Run(nome, func(t *testing.T) {
			conferirErro(t, enviar(t, defeito), 422, "entrada_invalida", strings.Fields(nome)[0])
		})
	}
	if n := c.prescricoes(t); n != 0 {
		t.Fatalf("prescrições = %d, esperado 0", n)
	}
	if w := enviar(t, nil); w.Code != 201 {
		t.Fatalf("resposta = %d %s, esperado 201", w.Code, w.Body)
	}
}

// RF-34: a troca guarda o valor antigo, o novo e o motivo, e avisa o responsável.
func TestHistoricoDaTroca(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, time.Now(), fixa("1", "08:00"))
	h := api(t, c.pool)
	caminho := "/prescricoes/" + antiga.String() + "/alterar"

	conferirErro(t, c.pedir(t, h, c.Cuidadoras[0], caminho, corpoDaTroca(uuid.New(), " ")), 422, "entrada_invalida", "motivo")
	c.conferirDoses(t, time.Now().In(saoPaulo).AddDate(0, 0, 1), "08:00=1") // nada mudou

	nova := uuid.New()
	w := c.pedir(t, h, c.Cuidadoras[0], caminho, corpoDaTroca(nova, "Médico reduziu"))
	if w.Code != 201 {
		t.Fatalf("resposta = %d %s, esperado 201", w.Code, w.Body)
	}
	linhas, err := c.pool.Query(t.Context(), `SELECT concat_ws('|', motivo, item_tipo, item_id, autor_id,
			coalesce(valor_antigo->>'quantidade', 'nulo'), valor_antigo->>'horarios', valor_novo->>'id', valor_novo->>'quantidade')
		FROM alteracoes WHERE paciente_id = $1 ORDER BY criada_em`, c.Paciente)
	if err != nil {
		t.Fatal(err)
	}
	obtidas, err := pgx.CollectRows(linhas, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	esperadas := []string{
		fmt.Sprintf("cadastro|prescricao|%s|%s|nulo|%s|1", antiga, c.Responsavel, antiga),
		fmt.Sprintf(`Médico reduziu|prescricao|%s|%s|1|["08:00"]|%s|0.5`, antiga, c.Cuidadoras[0], nova),
	}
	if !slices.Equal(obtidas, esperadas) {
		t.Fatalf("histórico = %v\nesperado %v", obtidas, esperadas)
	}
	if n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE paciente_id = $1 AND tipo = 'prescricao_alterada'`); n != 1 {
		t.Fatalf("avisos = %d, esperado 1", n)
	}
}

// RF-09: a prescrição nova e a troca reavaliam a compra na mesma transação.
func TestReavaliaReposicao(t *testing.T) {
	c := novoCenario(t)
	_, err := c.pool.Exec(t.Context(), `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES (gen_random_uuid(), $1, $2, 30, 'contagem', $3, $4)`, c.Paciente, c.remedio, em(-1, 0, 0), c.Responsavel)
	if err != nil {
		t.Fatal(err)
	}
	const abertas = `SELECT count(*) FROM reposicoes WHERE paciente_id = $1 AND situacao = 'aberta'`
	antiga := c.criar(t, em(0, 9, 0), fixa("1", "08:00"))
	if n := c.contar(t, abertas); n != 0 {
		t.Fatalf("reposições = %d, esperado 0: 30 doses", n)
	}
	c.trocar(t, em(0, 10, 0), antiga, valeAmanha(fixa("5", "08:00")))
	if n := c.contar(t, abertas); n != 1 {
		t.Fatalf("reposições = %d, esperado 1: 6 doses", n)
	}
}

// RF-07
func TestRepetida(t *testing.T) {
	c := novoCenario(t)
	h := api(t, c.pool)
	conferirRepeticao := func(caminho string, corpo string) string {
		t.Helper()
		primeira := c.pedir(t, h, c.Responsavel, caminho, corpo)
		repetida := c.pedir(t, h, c.Responsavel, caminho, corpo)
		if primeira.Code != 201 || repetida.Code != 200 || primeira.Body.String() != repetida.Body.String() {
			t.Fatalf("respostas = %d %s\n%d %s", primeira.Code, primeira.Body, repetida.Code, repetida.Body)
		}
		var p contrato
		if err := json.Unmarshal(primeira.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p.ID.String()
	}
	idNova := uuid.New()
	corpoNova := corpoDaNova(idNova)
	nova := conferirRepeticao("/remedios/"+c.remedio.String()+"/prescricoes", corpoNova)
	troca := conferirRepeticao("/prescricoes/"+nova+"/alterar", corpoDaTroca(uuid.New(), "Médico alterou"))
	conferirRepeticao("/prescricoes/"+troca+"/voltar", corpoDaVolta(uuid.New()))
	if n := c.prescricoes(t); n != 3 {
		t.Fatalf("prescrições = %d, esperado 3", n)
	}
	if n := c.contar(t, `SELECT count(*) FROM alteracoes WHERE paciente_id = $1`); n != 3 {
		t.Fatalf("alterações = %d, esperado 3", n)
	}

	// O mesmo id em outro autor, outro item ou outro paciente.
	b := cenarioEm(t, c.pool)
	unica := b.criar(t, time.Now(), fixa("1", "08:00"))
	conferirErro(t, c.pedir(t, h, c.Cuidadoras[0], "/remedios/"+c.remedio.String()+"/prescricoes", corpoNova), 409, "id_em_uso", "")
	conferirErro(t, c.pedir(t, h, c.Responsavel, "/remedios/"+c.outroRemedio(t).String()+"/prescricoes", corpoNova), 409, "id_em_uso", "")
	conferirErro(t, b.pedir(t, h, b.Responsavel, "/remedios/"+b.remedio.String()+"/prescricoes", corpoNova), 409, "id_em_uso", "")
	conferirErro(t, b.pedir(t, h, b.Responsavel, "/prescricoes/"+unica.String()+"/alterar", corpoDaTroca(idNova, "Médico alterou")), 409, "id_em_uso", "")
	conferirErro(t, b.pedir(t, h, b.Responsavel, "/prescricoes/"+unica.String()+"/alterar", corpoDaTroca(unica, "Médico alterou")), 409, "id_em_uso", "")
	b.conferirDoses(t, time.Now().In(saoPaulo).AddDate(0, 0, 1), "08:00=1")
}

// RF-02
func TestOutroPaciente(t *testing.T) {
	a := novoCenario(t)
	b := cenarioEm(t, a.pool)
	h := api(t, a.pool)
	antiga := b.criar(t, time.Now(), fixa("1", "08:00"))
	atual := b.trocar(t, time.Now(), antiga, valeAmanha(fixa("2", "08:00")))
	for _, remedio := range []string{b.remedio.String(), uuid.NewString(), "nao-e-id"} {
		conferirErro(t, a.pedir(t, h, a.Responsavel, "/remedios/"+remedio+"/prescricoes", corpoDaNova(uuid.New())), 404, "nao_encontrado", "")
	}
	for _, prescricao := range []string{atual.String(), uuid.NewString(), "nao-e-id"} {
		conferirErro(t, a.pedir(t, h, a.Responsavel, "/prescricoes/"+prescricao+"/alterar", corpoDaTroca(uuid.New(), "Médico alterou")), 404, "nao_encontrado", "")
		conferirErro(t, a.pedir(t, h, a.Responsavel, "/prescricoes/"+prescricao+"/voltar", corpoDaVolta(uuid.New())), 404, "nao_encontrado", "")
	}
	// A trava do remédio também recusaria. A leitura já não pode trazer a linha.
	err := banco.EmTransacao(t.Context(), a.pool, func(tx pgx.Tx) error {
		_, err := ler(t.Context(), tx, a.Paciente, atual)
		return err
	})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("erro = %v, esperado nenhuma linha", err)
	}
	if n := a.prescricoes(t) + b.prescricoes(t); n != 2 {
		t.Fatalf("prescrições = %d, esperado 2", n)
	}
}

// A resposta segue o esquema `Prescricao` do contrato, campo a campo.
func TestContrato(t *testing.T) {
	c := novoCenario(t)
	h := api(t, c.pool)
	id, nova := uuid.New(), uuid.New()
	conferir := func(w *httptest.ResponseRecorder, esperado string) {
		t.Helper()
		var obtido, certo map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &obtido); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(esperado), &certo); err != nil {
			t.Fatal(err)
		}
		if w.Code != 201 || fmt.Sprint(obtido) != fmt.Sprint(certo) {
			t.Fatalf("resposta = %d %v\nesperado %v", w.Code, obtido, certo)
		}
	}
	antes := time.Now()
	w := c.pedir(t, h, c.Cuidadoras[0], "/remedios/"+c.remedio.String()+"/prescricoes",
		fmt.Sprintf(`{"id":%q,"tipo":"se_necessario","quantidade":"20","intervalo_minimo_min":360,"maximo_dia":4}`, id))
	troca := c.pedir(t, h, c.Responsavel, "/prescricoes/"+id.String()+"/alterar", corpoDaTroca(nova, "Médico alterou"))
	if diaCivil(antes, saoPaulo) != diaCivil(time.Now(), saoPaulo) {
		t.Skip("o dia virou durante o teste")
	}
	conferir(w, fmt.Sprintf(`{"id":%q,"remedio_id":%q,"serie_id":%q,"tipo":"se_necessario","quantidade":"20","horarios":[],
		"horarios_primeiro_dia":null,"dias_semana":[0,1,2,3,4,5,6],"inicio":%q,"fim":null,"encerrada_em":null,"substituida_por":null,
		"intervalo_minimo_min":360,"maximo_dia":4,"orientacao":"","referencia_dia":null,"tem_anterior":false,
		"autor":{"id":%q,"nome":"Cuidadora Um"}}`, id, c.remedio, id, antes.In(saoPaulo).Format(time.DateOnly), c.Cuidadoras[0]))
	conferir(troca, fmt.Sprintf(`{"id":%q,"remedio_id":%q,"serie_id":%q,"tipo":"fixa","quantidade":"0.5","horarios":["08:00"],
		"horarios_primeiro_dia":null,"dias_semana":[0,1,2,3,4,5,6],"inicio":%q,"fim":null,"encerrada_em":null,"substituida_por":null,
		"intervalo_minimo_min":null,"maximo_dia":null,"orientacao":"","referencia_dia":null,"tem_anterior":true,
		"autor":{"id":%q,"nome":"Responsável Fictício"}}`, nova, c.remedio, id, antes.In(saoPaulo).AddDate(0, 0, 1).Format(time.DateOnly), c.Responsavel))
}

func corpoDaNova(id uuid.UUID) string {
	return fmt.Sprintf(`{"id":%q,"tipo":"fixa","quantidade":"1","horarios":["08:00","20:00"]}`, id)
}

func corpoDaTroca(id uuid.UUID, motivo string) string {
	return fmt.Sprintf(`{"id":%q,"motivo":%q,"comecar_agora":false,"tipo":"fixa","quantidade":"0.5","horarios":["08:00"]}`, id, motivo)
}

func corpoDaVolta(id uuid.UUID) string {
	return fmt.Sprintf(`{"id":%q,"motivo":"Alteração errada"}`, id)
}

// api monta as rotas atrás da sessão e do Proteger de verdade.
func api(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	s := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, s.Autenticar(acesso.Proteger(pool, rota)))
	}
	return mux
}

// requisicao monta um POST com sessão nova do usuário.
func (c cenario) requisicao(t *testing.T, usuario uuid.UUID, resto, corpo string) *http.Request {
	t.Helper()
	token := uuid.NewString()
	_, err := c.pool.Exec(t.Context(),
		`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/pacientes/"+c.Paciente.String()+resto, strings.NewReader(corpo))
	r.Header.Set("Authorization", "Bearer "+token)
	return r
}

func (c cenario) pedir(t *testing.T, h http.Handler, usuario uuid.UUID, resto, corpo string) *httptest.ResponseRecorder {
	t.Helper()
	r := c.requisicao(t, usuario, resto, corpo)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func conferirErro(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	var e struct{ Codigo, Detalhe string }
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatal(err)
	}
	if w.Code != status || e.Codigo != codigo || e.Detalhe != detalhe {
		t.Fatalf("resposta = %d %s, esperado %d %s %q", w.Code, w.Body, status, codigo, detalhe)
	}
}

func comFim(r regra, dia time.Time) regra {
	fim := dia.Format(time.DateOnly)
	r.Fim = &fim
	return r
}

func exigirFimInvalido(t *testing.T, err error) {
	t.Helper()
	if !reflect.DeepEqual(err, web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", "fim")) {
		t.Fatalf("erro = %v, esperado 422 no campo fim", err)
	}
}

func TestFimEncerraAsDoses(t *testing.T) {
	c := novoCenario(t)
	c.criar(t, em(0, 7, 0), comFim(fixa("1", "08:00"), em(2, 0, 0)))
	c.conferirDoses(t, em(2, 7, 0), "08:00=1")
	c.conferirDoses(t, em(3, 7, 0))
}

// O último dia não pode vir antes do primeiro: amanhã na troca comum, hoje em `comecar_agora`.
func TestFimAntesDoInicio(t *testing.T) {
	c := novoCenario(t)
	id := c.criar(t, em(0, 7, 0), fixa("1", "08:00"))
	hoje := comFim(fixa("2", "08:00"), em(0, 0, 0))
	_, err := c.tentarTrocar(t.Context(), em(0, 9, 0), id, valeAmanha(hoje))
	exigirFimInvalido(t, err)
	c.conferirDoses(t, em(1, 7, 0), "08:00=1")
	// É assim que se para um remédio: último dia hoje, sem outra dose marcada.
	c.trocar(t, em(0, 9, 0), id, comecaAgora(hoje))
	c.conferirDoses(t, em(1, 7, 0))
}

func TestVoltarMantemFim(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, em(0, 7, 0), comFim(fixa("1", "08:00"), em(3, 0, 0)))
	nova := c.trocar(t, em(0, 9, 0), antiga, valeAmanha(fixa("2", "08:00")))
	c.trocar(t, em(1, 9, 0), nova, volta())
	c.conferirDoses(t, em(3, 7, 0), "08:00=1")
	c.conferirDoses(t, em(4, 7, 0))
}

func TestVoltarComFimVencido(t *testing.T) {
	c := novoCenario(t)
	antiga := c.criar(t, em(0, 7, 0), comFim(fixa("1", "08:00"), em(1, 0, 0)))
	nova := c.trocar(t, em(0, 9, 0), antiga, valeAmanha(fixa("2", "08:00")))
	_, err := c.tentarTrocar(t.Context(), em(5, 9, 0), nova, volta())
	exigirFimInvalido(t, err)
	c.conferirDoses(t, em(6, 7, 0), "08:00=2")
}

// O campo chega pela rota e vale para os três tipos.
func TestFimNosTresTipos(t *testing.T) {
	horarios := []string{"08:00"}
	for tipo, corpo := range map[string]map[string]any{
		"fixa":          {"quantidade": "1", "horarios": horarios},
		"variavel":      {"horarios": horarios, "orientacao": "Tabela", "referencia_dia": "20"},
		"se_necessario": {"quantidade": "1", "intervalo_minimo_min": 60, "maximo_dia": 4},
	} {
		t.Run(tipo, func(t *testing.T) {
			c := novoCenario(t)
			corpo["tipo"], corpo["fim"] = tipo, "2999-12-31"
			c.conferirCampos(t, corpo, map[string]map[string]any{
				"fim vazio": {"fim": ""}, "fim em outro formato": {"fim": "10/03/2999"},
				"fim que não existe": {"fim": "2999-02-30"}, "fim passado": {"fim": "2026-01-01"},
			})
			if n := c.contar(t, `SELECT count(*) FROM prescricoes WHERE paciente_id = $1 AND fim = '2999-12-31' AND fim_previsto = fim`); n != 1 {
				t.Fatalf("prescrições com fim = %d, esperado 1", n)
			}
		})
	}
}
