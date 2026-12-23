package dose

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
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

// data é o dia 2026-03-02+n como data civil.
func data(n int) time.Time { return time.Date(2026, time.March, 2+n, 0, 0, 0, 0, time.UTC) }

// cenario é uma família com um remédio injetável sem prescrição.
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
	c := cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool, remedio: uuid.New()}
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio fictício', 'ml', 'injetavel', 30, false, 10)`, c.remedio, c.Paciente)
	return c
}

func (c cenario) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func (c cenario) membro() acesso.Membro {
	return acesso.Membro{Usuario: c.Responsavel, Paciente: c.Paciente, Papel: "responsavel", Fuso: saoPaulo}
}

// fixa grava uma prescrição que vale desde o dia n. `primeiroDia` nulo mantém os horários.
func (c cenario) fixa(t *testing.T, n int, primeiroDia []string, horarios ...string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, horarios_primeiro_dia, inicio, orientacao, autor_id)
		VALUES ($1, $2, $3, $1, 'fixa', 0.5, $4, $5, $6, 'Depois do café', $7)`,
		id, c.Paciente, c.remedio, horarios, primeiroDia, data(n), c.Responsavel)
	return id
}

func (c cenario) seNecessario(t *testing.T, n int) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, inicio, intervalo_minimo_min, maximo_dia, autor_id)
		VALUES ($1, $2, $3, $1, 'se_necessario', 2, $4, 360, 4, $5)`,
		id, c.Paciente, c.remedio, data(n), c.Responsavel)
	return id
}

// encerrar grava o que a troca com `comecar_agora` grava na prescrição antiga.
func (c cenario) encerrar(t *testing.T, prescricao uuid.UUID, quando time.Time) {
	t.Helper()
	c.executar(t, `UPDATE prescricoes SET encerrada_em = $2 WHERE id = $1`, prescricao, quando)
}

type relato struct {
	prescricao uuid.UUID
	autor      uuid.UUID // vazio é a primeira cuidadora
	prevista   time.Time // zero é dose só se necessário
	ocorrido   time.Time
	gravado    time.Time // zero é a hora do fato
	resultado  string    // vazio é `dada`
	conflito   *uuid.UUID
	local      *string
}

func (c cenario) relatar(t *testing.T, r relato) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if r.autor == uuid.Nil {
		r.autor = c.Cuidadoras[0]
	}
	if r.gravado.IsZero() {
		r.gravado = r.ocorrido
	}
	if r.resultado == "" {
		r.resultado = "dada"
	}
	var prevista *time.Time
	if !r.prevista.IsZero() {
		prevista = &r.prevista
	}
	c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, gravado_em, dia, remedio_id, prescricao_id,
			prevista_para, resultado, quantidade, conflito_com, local_aplicacao)
		SELECT $1, $2, 'dose', $3, $4, $5, $6, remedio_id, id, $8, $9, CASE WHEN $9 = 'dada' THEN 0.5 END, $10, $11
		FROM prescricoes WHERE id = $7`,
		id, c.Paciente, r.autor, r.ocorrido, r.gravado, r.ocorrido.In(saoPaulo).Format(time.DateOnly), r.prescricao,
		prevista, r.resultado, r.conflito, r.local)
	return id
}

func (c cenario) anular(t *testing.T, registro uuid.UUID) {
	t.Helper()
	c.executar(t, `UPDATE registros SET anulado_em = now(), anulado_por = $2, anulado_motivo = 'Engano' WHERE id = $1`, registro, c.Responsavel)
}

func (c cenario) doDia(t *testing.T, n int, agora time.Time) (doses []DoseDoDia) {
	t.Helper()
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) (err error) {
		doses, err = DoDia(t.Context(), tx, c.membro(), data(n), agora)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return doses
}

func (c cenario) avulsas(t *testing.T, n int, agora time.Time) (doses []DoseSeNecessario) {
	t.Helper()
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) (err error) {
		doses, err = SeNecessario(t.Context(), tx, c.membro(), data(n), agora)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return doses
}

// conferir compara as doses do dia, no formato `HH:MM=situação`.
func (c cenario) conferir(t *testing.T, n int, agora time.Time, esperadas ...string) []DoseDoDia {
	t.Helper()
	doses := c.doDia(t, n, agora)
	obtidas := []string{}
	for _, d := range doses {
		obtidas = append(obtidas, d.PrevistaPara.In(saoPaulo).Format("15:04")+"="+d.Situacao)
	}
	if !slices.Equal(obtidas, esperadas) {
		t.Fatalf("doses = %v, esperado %v", obtidas, esperadas)
	}
	return doses
}

func TestPendenteEAtrasada(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa(t, 0, nil, "20:00", "08:00")
	c.conferir(t, 0, em(0, 7, 59), "08:00=pendente", "20:00=pendente")
	c.conferir(t, 0, em(0, 8, 0), "08:00=pendente", "20:00=pendente")
	doses := c.conferir(t, 0, em(0, 8, 1), "08:00=atrasada", "20:00=pendente")

	d := doses[0]
	if d.Prescricao != p || d.Remedio != c.remedio || d.RemedioNome != "Remédio fictício" || d.Unidade != "ml" ||
		d.Via != "injetavel" || d.Tipo != "fixa" || d.Quantidade == nil || d.Quantidade.String() != "0.5" ||
		d.Orientacao != "Depois do café" || d.UltimoLocal != nil || len(d.Registros) != 0 {
		t.Errorf("dose = %+v", d)
	}
	c.conferir(t, -1, em(0, 8, 1))
}

func TestVariavelSemQuantidade(t *testing.T) { // RF-36
	c := novoCenario(t)
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, horarios, inicio, referencia_dia, autor_id)
		VALUES ($1, $2, $3, $1, 'variavel', '{08:00}', $4, 20, $5)`, uuid.New(), c.Paciente, c.remedio, data(0), c.Responsavel)
	if d := c.conferir(t, 0, em(0, 7, 0), "08:00=pendente")[0]; d.Quantidade != nil || d.Tipo != "variavel" {
		t.Errorf("quantidade = %v, tipo = %s", d.Quantidade, d.Tipo)
	}
}

func TestDada(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa(t, 0, nil, "08:00", "20:00")
	local := "Coxa direita"
	id := c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5), local: &local})
	doses := c.conferir(t, 0, em(0, 9, 0), "08:00=dada", "20:00=pendente")

	d := doses[0]
	if !slices.Equal(d.Registros, []uuid.UUID{id}) || len(d.Relatos) != 1 {
		t.Fatalf("registros = %v, relatos = %d", d.Registros, len(d.Relatos))
	}
	if r := d.Relatos[0]; r.AutorNome != "Cuidadora Um" || !r.Registro.OcorridoEm.Equal(em(0, 8, 5)) {
		t.Errorf("autor = %q, hora = %v", r.AutorNome, r.Registro.OcorridoEm)
	}
	// RF-37: a próxima dose mostra o último local.
	if l := doses[1].UltimoLocal; l == nil || l.Local != local || !l.OcorridoEm.Equal(em(0, 8, 5)) {
		t.Errorf("último local = %+v", l)
	}
}

// A dose pertence ao dia do horário previsto, e não ao dia em que foi dada.
func TestDadaDepoisDaMeiaNoite(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa(t, 0, nil, "00:00", "23:50")
	c.relatar(t, relato{prescricao: p, prevista: em(0, 23, 50), ocorrido: em(1, 0, 10)})
	c.conferir(t, 0, em(1, 1, 0), "00:00=atrasada", "23:50=dada")
	c.conferir(t, 1, em(1, 0, 0), "00:00=pendente", "23:50=pendente")
}

// RF-05: enquanto restar um relato de dose dada, ela não volta a pendente.
func TestDadaEmConflito(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa(t, 0, nil, "08:00")
	primeira := c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0)})
	segunda := c.relatar(t, relato{prescricao: p, autor: c.Cuidadoras[1], prevista: em(0, 8, 0), ocorrido: em(0, 8, 10), conflito: &primeira})
	d := c.conferir(t, 0, em(0, 9, 0), "08:00=dada")[0]
	if !slices.Equal(d.Registros, []uuid.UUID{primeira, segunda}) {
		t.Errorf("registros = %v", d.Registros)
	}
	c.executar(t, `UPDATE registros SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = $2, conflito_resolvido_em = now() WHERE id = $1`,
		segunda, c.Responsavel)
	c.anular(t, primeira)
	c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 40), resultado: "recusada"})
	d = c.conferir(t, 0, em(0, 9, 0), "08:00=dada")[0]
	if len(d.Relatos) != 3 || d.Relatos[0].AnuladoPorNome == nil || *d.Relatos[0].AnuladoPorNome != "Responsável Fictício" ||
		d.Relatos[1].ResolvidoPorNome == nil || *d.Relatos[1].ResolvidoPorNome != "Responsável Fictício" {
		t.Errorf("relatos = %+v", d.Relatos)
	}
}

func TestRecusadaSegueAberta(t *testing.T) { // RF-30
	c := novoCenario(t)
	p := c.fixa(t, 0, nil, "08:00")
	c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0), resultado: "nao_dada"})
	c.conferir(t, 0, em(0, 9, 0), "08:00=nao_dada")
	recusa := c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5), resultado: "recusada"})
	c.conferir(t, 0, em(0, 9, 0), "08:00=recusada")
	c.relatar(t, relato{prescricao: p, autor: c.Cuidadoras[1], prevista: em(0, 8, 0), ocorrido: em(0, 8, 30)})
	d := c.conferir(t, 0, em(0, 9, 0), "08:00=dada")[0]
	if len(d.Registros) != 3 || d.Registros[1] != recusa {
		t.Errorf("registros = %v", d.Registros)
	}
	c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 45), resultado: "recusada", conflito: &d.Registros[2]})
	c.conferir(t, 0, em(0, 9, 0), "08:00=dada")
}

// RF-19: a troca às 8h30 com `comecar_agora` não esconde nem repete a dose das 8h.
func TestDadaDaPrescricaoAntiga(t *testing.T) {
	c := novoCenario(t)
	antiga := c.fixa(t, -3, nil, "08:00", "20:00")
	c.relatar(t, relato{prescricao: antiga, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0)})
	c.encerrar(t, antiga, em(0, 8, 30))
	nova := c.fixa(t, 0, []string{"20:00"}, "08:00", "20:00")
	doses := c.conferir(t, 0, em(0, 9, 0), "08:00=dada", "20:00=pendente")
	if doses[0].Prescricao != antiga || doses[1].Prescricao != nova {
		t.Error("a dose dada é da antiga, e a pendente é da nova")
	}
	c.conferir(t, 1, em(0, 9, 0), "08:00=pendente", "20:00=pendente")
}

// A dose registrada aparece mesmo quando o fim da prescrição recuou depois dela.
func TestDadaForaDaVigencia(t *testing.T) {
	c := novoCenario(t)
	antiga := c.fixa(t, 0, nil, "00:05")
	c.relatar(t, relato{prescricao: antiga, prevista: em(1, 0, 5), ocorrido: em(0, 23, 55)})
	c.executar(t, `UPDATE prescricoes SET fim = $2 WHERE id = $1`, antiga, data(0))
	c.conferir(t, 1, em(1, 1, 0), "00:05=dada")
	c.conferir(t, 2, em(2, 1, 0))
}

func TestConferirAntes(t *testing.T) { // RF-32
	pool := testebanco.Novo(t)
	preparar := func(t *testing.T) (c cenario, antiga uuid.UUID) {
		c = cenarioEm(t, pool)
		antiga = c.fixa(t, -3, nil, "08:00", "20:00")
		c.encerrar(t, antiga, em(0, 8, 30))
		c.fixa(t, 0, []string{"09:00", "20:00"}, "09:00", "20:00")
		return c, antiga
	}
	t.Run("gravada depois da troca", func(t *testing.T) {
		c, antiga := preparar(t)
		c.conferir(t, 0, em(0, 10, 0), "09:00=atrasada", "20:00=pendente")
		id := c.relatar(t, relato{prescricao: antiga, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0), gravado: em(0, 9, 30)})
		c.conferir(t, 0, em(0, 10, 0), "08:00=dada", "09:00=conferir_antes", "20:00=conferir_antes")
		c.conferir(t, 1, em(0, 10, 0), "09:00=pendente", "20:00=pendente")
		c.anular(t, id)
		c.conferir(t, 0, em(0, 10, 0), "09:00=atrasada", "20:00=pendente")
	})
	t.Run("recusa não marca", func(t *testing.T) {
		c, antiga := preparar(t)
		c.relatar(t, relato{prescricao: antiga, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0), gravado: em(0, 9, 30), resultado: "recusada"})
		c.conferir(t, 0, em(0, 10, 0), "08:00=recusada", "09:00=atrasada", "20:00=pendente")
	})
	t.Run("dose antiga de outro dia não marca", func(t *testing.T) {
		c, antiga := preparar(t)
		c.relatar(t, relato{prescricao: antiga, prevista: em(-1, 20, 0), ocorrido: em(-1, 20, 0), gravado: em(0, 9, 30)})
		c.conferir(t, 0, em(0, 10, 0), "09:00=atrasada", "20:00=pendente")
		c.conferir(t, -1, em(0, 10, 0), "08:00=atrasada", "20:00=dada")
	})
	t.Run("outro remédio não é marcado", func(t *testing.T) {
		c, antiga := preparar(t)
		c.relatar(t, relato{prescricao: antiga, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0), gravado: em(0, 9, 30)})
		outro := cenario{FamiliaFicticia: c.FamiliaFicticia, pool: pool, remedio: uuid.New()}
		c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
			VALUES ($1, $2, 'Outro fictício', 'ml', 'oral', 30, false, 10)`, outro.remedio, c.Paciente)
		outro.fixa(t, 0, nil, "21:00")
		c.conferir(t, 0, em(0, 10, 0), "08:00=dada", "09:00=conferir_antes", "20:00=conferir_antes", "21:00=pendente")
	})
	t.Run("dada depois da meia-noite", func(t *testing.T) {
		c := cenarioEm(t, pool)
		antiga := c.fixa(t, -3, nil, "23:50")
		c.encerrar(t, antiga, em(0, 0, 20))
		c.fixa(t, 0, nil, "00:30")
		c.relatar(t, relato{prescricao: antiga, prevista: em(-1, 23, 50), ocorrido: em(0, 0, 10), gravado: em(0, 0, 25)})
		c.conferir(t, 0, em(0, 0, 26), "00:30=conferir_antes")
		c.conferir(t, -1, em(0, 0, 26), "23:50=dada")
	})
	t.Run("a antiga era só se necessário", func(t *testing.T) {
		c := cenarioEm(t, pool)
		antiga := c.seNecessario(t, -3)
		c.encerrar(t, antiga, em(0, 8, 30))
		c.fixa(t, 0, nil, "20:00")
		c.relatar(t, relato{prescricao: antiga, ocorrido: em(0, 8, 0), gravado: em(0, 9, 30)})
		c.conferir(t, 0, em(0, 10, 0), "20:00=conferir_antes")
	})
}

// RF-19: a troca comum mantém as doses de hoje até o fim do dia.
func TestUltimoDiaDaAntiga(t *testing.T) {
	c := novoCenario(t)
	antiga := c.fixa(t, -3, nil, "20:00")
	c.executar(t, `UPDATE prescricoes SET fim = $2 WHERE id = $1`, antiga, data(0))
	c.conferir(t, 0, em(0, 10, 0), "20:00=pendente")
	c.conferir(t, 1, em(0, 10, 0))
}

func TestAnuladaVolta(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa(t, 0, nil, "08:00")
	id := c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 7, 50)})
	c.conferir(t, 0, em(0, 7, 55), "08:00=dada")
	c.anular(t, id)
	c.conferir(t, 0, em(0, 7, 55), "08:00=pendente")
	d := c.conferir(t, 0, em(0, 8, 1), "08:00=atrasada")[0]
	if !slices.Equal(d.Registros, []uuid.UUID{id}) {
		t.Errorf("o relato anulado segue visível: registros = %v", d.Registros)
	}
}

func TestSoSeNecessario(t *testing.T) {
	c := novoCenario(t)
	antiga := c.seNecessario(t, -3)
	c.conferir(t, 0, em(0, 9, 0))
	doses := c.avulsas(t, 0, em(0, 9, 0))
	if len(doses) != 1 || doses[0].UltimaDose != nil || doses[0].UltimoLocal != nil {
		t.Fatalf("doses = %+v", doses)
	}
	if d := doses[0]; d.Prescricao != antiga || d.Remedio != c.remedio || d.RemedioNome != "Remédio fictício" || d.Unidade != "ml" ||
		d.Via != "injetavel" || d.Quantidade.String() != "2" || d.IntervaloMinimoMin != 360 || d.MaximoDia != 4 {
		t.Errorf("dose = %+v", d)
	}

	local := "Abdômen"
	c.relatar(t, relato{prescricao: antiga, ocorrido: em(-2, 9, 0), local: &local})
	ultima := c.relatar(t, relato{prescricao: antiga, ocorrido: em(-1, 22, 0)})
	c.anular(t, c.relatar(t, relato{prescricao: antiga, ocorrido: em(0, 7, 0), local: &local}))
	c.relatar(t, relato{prescricao: antiga, ocorrido: em(0, 8, 0), resultado: "recusada"})

	// A troca não apaga a última dose: ela é do remédio, e não da prescrição.
	c.encerrar(t, antiga, em(0, 8, 30))
	nova := c.seNecessario(t, 0)
	doses = c.avulsas(t, 0, em(0, 9, 0))
	if len(doses) != 1 || doses[0].Prescricao != nova {
		t.Fatalf("a encerrada hoje não aceita dose hoje: %+v", doses)
	}
	d := doses[0]
	if d.UltimaDose == nil || d.UltimaDose.Registro != ultima || d.UltimaDose.Autor != c.Cuidadoras[0] ||
		d.UltimaDose.AutorNome != "Cuidadora Um" || !d.UltimaDose.OcorridoEm.Equal(em(-1, 22, 0)) {
		t.Errorf("última dose = %+v", d.UltimaDose)
	}
	if d.UltimoLocal == nil || d.UltimoLocal.Local != local || !d.UltimoLocal.OcorridoEm.Equal(em(-2, 9, 0)) {
		t.Errorf("último local = %+v", d.UltimoLocal)
	}
	if ontem := c.avulsas(t, -1, em(0, 9, 0)); len(ontem) != 1 || ontem[0].Prescricao != antiga {
		t.Errorf("ontem valia a antiga: %+v", ontem)
	}
}

func TestOutroPaciente(t *testing.T) { // RF-02
	c := novoCenario(t)
	p := c.fixa(t, 0, nil, "08:00")
	c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0)})
	c.seNecessario(t, 0)
	outra := cenario{FamiliaFicticia: testebanco.Familia(t, c.pool), pool: c.pool}
	outra.conferir(t, 0, em(0, 9, 0))
	if doses := outra.avulsas(t, 0, em(0, 9, 0)); len(doses) != 0 {
		t.Errorf("doses de outro paciente: %+v", doses)
	}
	// Cada query filtra por si, mesmo com o id do remédio alheio.
	q := repository.New(c.pool)
	relatos, err := q.DoseRelatosDoDia(t.Context(), repository.DoseRelatosDoDiaParams{
		PacienteID: outra.Paciente, De: em(0, 0, 0), Ate: em(1, 0, 0), Dia: data(0),
	})
	if err != nil || len(relatos) != 0 {
		t.Errorf("relatos de outro paciente: %d, erro %v", len(relatos), err)
	}
	ultimas, err := q.DoseUltimas(t.Context(), repository.DoseUltimasParams{PacienteID: outra.Paciente, Remedios: []uuid.UUID{c.remedio}})
	if err != nil || len(ultimas) != 0 {
		t.Errorf("última dose de outro paciente: %d, erro %v", len(ultimas), err)
	}
}
