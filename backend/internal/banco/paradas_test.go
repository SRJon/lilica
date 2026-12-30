package banco_test

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"slices"
	"testing"
	"testing/fstest"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/pressly/goose/v3"

	"github.com/SRJon/lilica/backend/db"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

const inserirParada = `INSERT INTO paradas (id, paciente_id, remedio_id, autor_id, motivo, parado_em)
	VALUES ($1, $2, $3, $4, 'motivo fictício', $5)`

// parar grava uma parada aberta no remédio, sem tocar nas prescrições.
func (c cenario) parar(remedio uuid.UUID) (uuid.UUID, error) {
	id := uuid.New()
	return id, c.executar(inserirParada, id, c.Paciente, remedio, c.Responsavel, oitoHoras)
}

func (c cenario) deveParar(t *testing.T, remedio uuid.UUID) uuid.UUID {
	t.Helper()
	id, err := c.parar(remedio)
	if err != nil {
		t.Fatalf("a parada deveria entrar: %v", err)
	}
	return id
}

func (c cenario) outroRemedio(t *testing.T, nome string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.deveEntrar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, $3, 'comprimido', 'oral', 30, false, 10)`, id, c.Paciente, nome)
	return id
}

// RF-51: a regra do banco é a última defesa contra duas paradas do mesmo remédio.
func TestParadaUmaAberta(t *testing.T) {
	c := novoCenario(t)
	primeira := c.deveParar(t, c.remedio)
	_, err := c.parar(c.remedio)
	deveViolar(t, err, "paradas_uma_aberta")

	c.deveParar(t, c.outroRemedio(t, "Outro fictício"))
	c.deveEntrar(t, `UPDATE paradas SET voltou_em = $2, voltou_por = $3 WHERE id = $1`,
		primeira, oitoHoras.Add(time.Hour), c.Responsavel)
	c.deveParar(t, c.remedio)
}

func TestParadaRegras(t *testing.T) {
	c := novoCenario(t)
	const comVolta = `INSERT INTO paradas
		(id, paciente_id, remedio_id, autor_id, motivo, parado_em, voltou_em, voltou_por, desfeita)
		VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)`
	depois := oitoHoras.Add(time.Hour)
	casos := []struct {
		nome, motivo string
		voltouEm     *time.Time
		voltouPor    *uuid.UUID
		desfeita     bool
		regra        string
	}{
		{"motivo em branco", "  ", nil, nil, false, "paradas_motivo_preenchido"},
		{"volta sem autor", "motivo", &depois, nil, false, "paradas_volta_completa"},
		{"autor sem volta", "motivo", nil, &c.Responsavel, false, "paradas_volta_completa"},
		{"volta na hora da parada", "motivo", &oitoHoras, &c.Responsavel, false, "paradas_volta_completa"},
		{"volta antes da parada", "motivo", new(oitoHoras.Add(-time.Second)), &c.Responsavel, false, "paradas_volta_completa"},
		{"desfeita sem volta", "motivo", nil, nil, true, "paradas_desfeita_exige_volta"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			err := c.executar(comVolta, c.Paciente, c.remedio, c.Responsavel, caso.motivo, oitoHoras,
				caso.voltouEm, caso.voltouPor, caso.desfeita)
			deveViolar(t, err, caso.regra)
		})
	}
	c.deveEntrar(t, comVolta, c.Paciente, c.remedio, c.Responsavel, "motivo", oitoHoras, depois, c.Responsavel, true)
}

func TestParadaDeOutroRemedio(t *testing.T) {
	c := novoCenario(t)
	const prender = `UPDATE prescricoes SET encerrada_em = now(), parada_id = $2 WHERE id = $1`
	outra := c.deveParar(t, c.outroRemedio(t, "Outro fictício"))
	deveViolar(t, c.executar(prender, c.prescricao, outra), "prescricoes_parada_do_remedio")
	c.deveEntrar(t, prender, c.prescricao, c.deveParar(t, c.remedio))

	// O remédio de outro paciente também não entra na parada.
	vizinho := cenarioEm(t, c.pool)
	_, err := c.parar(vizinho.remedio)
	deveViolar(t, err, "paradas_remedio_do_paciente")
}

func TestParadaExigeEncerrada(t *testing.T) {
	c := novoCenario(t)
	parada := c.deveParar(t, c.remedio)
	deveViolar(t, c.executar(`UPDATE prescricoes SET parada_id = $2 WHERE id = $1`, c.prescricao, parada),
		"prescricoes_parada_encerra")
}

// RF-57: o servidor anterior traz só as quatro primeiras migrações e não conhece
// `parada_id`. O testebanco já aplicou as cinco.
func TestRF57VersaoAnterior(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()
	var versao int64
	if err := pool.QueryRow(ctx, `SELECT max(version_id) FROM goose_db_version`).Scan(&versao); err != nil {
		t.Fatal(err)
	}
	if versao < 5 {
		t.Fatalf("versão do banco = %d, esperada 5 ou maior", versao)
	}

	anteriores := fstest.MapFS{}
	for _, nome := range []string{"00001_inicial.sql", "00002_imutabilidade.sql", "00003_indice_doses.sql", "00004_fim_previsto.sql"} {
		conteudo, err := fs.ReadFile(db.Migracoes, "migrations/"+nome)
		if err != nil {
			t.Fatal(err)
		}
		anteriores[nome] = &fstest.MapFile{Data: conteudo}
	}
	conexao, err := sql.Open("pgx", pool.Config().ConnString())
	if err != nil {
		t.Fatal(err)
	}
	defer conexao.Close()
	provedor, err := goose.NewProvider(goose.DialectPostgres, conexao, anteriores)
	if err != nil {
		t.Fatal(err)
	}
	aplicadas, err := provedor.Up(ctx)
	if err != nil {
		t.Fatalf("a versão anterior não sobe: %v", err)
	}
	if len(aplicadas) != 0 {
		t.Errorf("a versão anterior aplicou %d migrações, esperado nenhuma", len(aplicadas))
	}
	cenarioEm(t, pool) // grava uma prescrição sem `parada_id`
}

// prescrever grava uma prescrição de 8h com início e fim em dias contados de 2026-03-02.
func (c cenario) prescrever(t *testing.T, inicio int, fim *int) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.deveEntrar(t, `INSERT INTO prescricoes
		(id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, fim, autor_id)
		VALUES ($1, $2, $3, $1, 'fixa', 1, '{08:00}', '2026-03-02'::date + $4::int, '2026-03-02'::date + $5::int, $6)`,
		id, c.Paciente, c.remedio, inicio, fim, c.Responsavel)
	return id
}

// vinculo é o que a parada altera numa prescrição.
func (c cenario) vinculo(t *testing.T, prescricao uuid.UUID) (encerrada *time.Time, parada *uuid.UUID) {
	t.Helper()
	err := c.pool.QueryRow(context.Background(), `SELECT encerrada_em, parada_id FROM prescricoes WHERE id = $1`, prescricao).
		Scan(&encerrada, &parada)
	if err != nil {
		t.Fatal(err)
	}
	return encerrada, parada
}

func (c cenario) parada(t *testing.T, em, voltou time.Time, desfeita bool) uuid.UUID {
	t.Helper()
	return testebanco.Parada(t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: c.remedio, Autor: c.Cuidadoras[0], Em: em, VoltouEm: voltou, Desfeita: desfeita,
	})
}

// RF-39, RF-44 e RF-58: a parada alcança a ativa, a que termina hoje e a que começa
// amanhã. A trocada, a terminada e a que nunca valeu ficam como estão, na parada e no
// desfazer.
func TestParadaEncerraEReabre(t *testing.T) {
	c := novoCenario(t)
	terminaHoje, amanha := c.prescrever(t, 0, new(0)), c.prescrever(t, 1, nil)
	terminada, trocada := c.prescrever(t, -5, new(-1)), c.prescrever(t, -5, nil)
	// Começaria amanhã e foi trocada hoje: o fim fica antes do início.
	nuncaValeu := c.prescrever(t, 1, new(0))
	antes := oitoHoras.Add(-time.Hour)
	c.deveEntrar(t, `UPDATE prescricoes SET encerrada_em = $2 WHERE id = $1`, trocada, antes)
	vizinho := cenarioEm(t, c.pool)

	parada := c.parada(t, oitoHoras, time.Time{}, false)
	for nome, id := range map[string]uuid.UUID{"ativa": c.prescricao, "termina hoje": terminaHoje, "amanhã": amanha} {
		if em, por := c.vinculo(t, id); em == nil || !em.Equal(oitoHoras) || por == nil || *por != parada {
			t.Errorf("%s: encerrada_em = %v e parada_id = %v", nome, em, por)
		}
	}
	intactas := func(quando string) {
		t.Helper()
		if em, por := c.vinculo(t, terminada); em != nil || por != nil {
			t.Errorf("%s, terminada: encerrada_em = %v e parada_id = %v", quando, em, por)
		}
		if em, por := c.vinculo(t, nuncaValeu); em != nil || por != nil {
			t.Errorf("%s, nunca valeu: encerrada_em = %v e parada_id = %v", quando, em, por)
		}
		if em, por := c.vinculo(t, trocada); em == nil || !em.Equal(antes) || por != nil {
			t.Errorf("%s, trocada: encerrada_em = %v e parada_id = %v", quando, em, por)
		}
		if em, por := vizinho.vinculo(t, vizinho.prescricao); em != nil || por != nil {
			t.Errorf("%s, outro paciente: encerrada_em = %v e parada_id = %v", quando, em, por)
		}
	}
	intactas("parada")

	q, ctx := repository.New(c.pool), context.Background()
	linhas, err := q.ParadaPrescricoes(ctx, repository.ParadaPrescricoesParams{PacienteID: c.Paciente, RemedioID: c.remedio, ParadaID: parada})
	if err != nil {
		t.Fatal(err)
	}
	if len(linhas) != 3 || linhas[2].Prescricao.ID != amanha || linhas[0].AutorNome != "Responsável Fictício" {
		t.Errorf("prescrições da parada = %+v", linhas)
	}
	_ = repository.RemedioPrescricoesRow(linhas[0]) // a ficha converte uma linha na outra

	voltar := repository.ParadaVoltarParams{PacienteID: c.Paciente, RemedioID: c.remedio, ID: parada,
		AutorID: c.Responsavel, Agora: oitoHoras.Add(time.Hour), Desfeita: true}
	for i, esperado := range []int64{1, 0} { // a segunda volta não acha parada aberta
		if n, err := q.ParadaVoltar(ctx, voltar); err != nil || n != esperado {
			t.Fatalf("volta %d: %d linhas, erro %v", i+1, n, err)
		}
	}
	// Outra parada do mesmo remédio não reabre as desta.
	reabrir := repository.ParadaReabrirPrescricoesParams{PacienteID: c.Paciente, RemedioID: c.remedio, ParadaID: uuid.New()}
	if n, err := q.ParadaReabrirPrescricoes(ctx, reabrir); err != nil || n != 0 {
		t.Fatalf("reabertura por outra parada: %d linhas, erro %v", n, err)
	}
	reabrir.ParadaID = parada
	if n, err := q.ParadaReabrirPrescricoes(ctx, reabrir); err != nil || n != 3 {
		t.Fatalf("reabertura: %d linhas, erro %v", n, err)
	}
	for _, id := range []uuid.UUID{c.prescricao, terminaHoje, amanha} {
		if em, por := c.vinculo(t, id); em != nil || por != nil {
			t.Errorf("reaberta: encerrada_em = %v e parada_id = %v", em, por)
		}
	}
	intactas("desfeita")
}

func TestParadaLeituras(t *testing.T) {
	c := novoCenario(t)
	vizinho := cenarioEm(t, c.pool)
	q, ctx := repository.New(c.pool), context.Background()
	hora := func(h int) time.Time { return oitoHoras.Add(time.Duration(h) * time.Hour) }

	desfeita := c.parada(t, hora(0), hora(2), true)
	comDoseNova := c.parada(t, hora(4), hora(6), false)
	aberta := c.parada(t, hora(10), time.Time{}, false)
	vizinho.parada(t, hora(0), hora(2), true)
	vizinho.parada(t, hora(10), time.Time{}, false)

	lida, err := q.ParadaLer(ctx, repository.ParadaLerParams{PacienteID: c.Paciente, RemedioID: c.remedio, ID: desfeita})
	if err != nil || !lida.Parada.Desfeita || lida.Parada.VoltouEm == nil || !lida.Parada.VoltouEm.Equal(hora(2)) || lida.AutorNome != "Cuidadora Um" {
		t.Errorf("parada lida = %+v, erro %v", lida, err)
	}
	for nome, p := range map[string]repository.ParadaLerParams{
		"outro remédio":  {PacienteID: c.Paciente, RemedioID: c.outroRemedio(t, "Outro fictício"), ID: desfeita},
		"outro paciente": {PacienteID: vizinho.Paciente, RemedioID: vizinho.remedio, ID: desfeita},
	} {
		if _, err := q.ParadaLer(ctx, p); !errors.Is(err, pgx.ErrNoRows) {
			t.Errorf("%s: erro = %v, esperado nenhuma linha", nome, err)
		}
	}

	atual, err := q.ParadaAberta(ctx, repository.ParadaAbertaParams{PacienteID: c.Paciente, RemedioID: c.remedio})
	if err != nil || atual.Parada.ID != aberta || atual.AutorNome != "Cuidadora Um" {
		t.Errorf("parada aberta = %+v, erro %v", atual, err)
	}

	outro := c
	outro.remedio = c.outroRemedio(t, "Mais novo fictício")
	maisNova := outro.parada(t, hora(11), time.Time{}, false)
	abertas, err := q.ParadasAbertas(ctx, c.Paciente)
	if err != nil || len(abertas) != 2 || abertas[0].Parada.ID != maisNova || abertas[0].RemedioNome != "Mais novo fictício" || abertas[1].Parada.ID != aberta {
		t.Errorf("paradas abertas = %+v, erro %v", abertas, err)
	}

	// As abertas entram sempre: a dose de ontem some com a parada de hoje (RF-40).
	for _, caso := range []struct {
		nome    string
		de, ate time.Time
		fechada []uuid.UUID
	}{
		{"antes de todas", hora(-5), hora(0), nil},
		{"na hora da parada", hora(-5), hora(0).Add(time.Second), []uuid.UUID{desfeita}},
		{"dentro", hora(1), hora(1).Add(time.Second), []uuid.UUID{desfeita}},
		{"na hora da volta", hora(2), hora(4), nil},
		{"as duas", hora(1), hora(5), []uuid.UUID{desfeita, comDoseNova}},
	} {
		linhas, err := q.ParadasDoPeriodo(ctx, repository.ParadasDoPeriodoParams{PacienteID: c.Paciente, De: caso.de, Ate: caso.ate})
		if err != nil {
			t.Fatal(err)
		}
		ids := []uuid.UUID{}
		for _, l := range linhas {
			ids = append(ids, l.Parada.ID)
			if l.AutorNome != "Cuidadora Um" {
				t.Errorf("%s: autor = %q", caso.nome, l.AutorNome)
			}
		}
		if esperado := append(slices.Clone(caso.fechada), aberta, maisNova); !slices.Equal(ids, esperado) {
			t.Errorf("%s: paradas = %v, esperado %v", caso.nome, ids, esperado)
		}
	}

	for _, caso := range []struct {
		de, ate time.Time
		total   int
	}{{hora(2), hora(2), 1}, {hora(0), hora(9), 1}, {hora(2).Add(time.Second), hora(9), 0}, {hora(0), hora(2).Add(-time.Second), 0}} {
		linhas, err := q.ParadasDesfeitasEntre(ctx, repository.ParadasDesfeitasEntreParams{PacienteID: c.Paciente, De: caso.de, Ate: caso.ate})
		if err != nil || len(linhas) != caso.total || (caso.total == 1 && linhas[0].ID != desfeita) {
			t.Errorf("desfeitas de %v a %v = %+v, erro %v", caso.de, caso.ate, linhas, err)
		}
	}
}

// RF-51: o id repetido não grava nada, nem quando é de outro paciente.
func TestParadaInserirRepetida(t *testing.T) {
	c := novoCenario(t)
	vizinho := cenarioEm(t, c.pool)
	id := c.parada(t, oitoHoras, time.Time{}, false)
	for _, dono := range []cenario{c, vizinho} {
		n, err := repository.New(c.pool).ParadaInserir(context.Background(), repository.ParadaInserirParams{
			ID: id, PacienteID: dono.Paciente, RemedioID: dono.remedio, AutorID: dono.Responsavel, Motivo: "outro motivo", ParadoEm: oitoHoras,
		})
		if err != nil || n != 0 {
			t.Errorf("id repetido: %d linhas, erro %v", n, err)
		}
	}
}

// RF-51: o id é achado mesmo sem saber de quem ele é, para virar `id_em_uso`.
func TestParadaPorID(t *testing.T) {
	c := novoCenario(t)
	vizinho := cenarioEm(t, c.pool)
	c.parada(t, oitoHoras, time.Time{}, false)
	id := vizinho.parada(t, oitoHoras, time.Time{}, false)
	q, ctx := repository.New(c.pool), context.Background()

	p, err := q.ParadaPorID(ctx, id)
	if err != nil || p.ID != id || p.PacienteID != vizinho.Paciente || p.RemedioID != vizinho.remedio || p.AutorID != vizinho.Cuidadoras[0] {
		t.Errorf("parada = %+v, erro %v", p, err)
	}
	if _, err := q.ParadaPorID(ctx, uuid.New()); !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("id inexistente: erro = %v, esperado nenhuma linha", err)
	}
}

// RF-49: só conta outro remédio em uso do mesmo paciente.
func TestParadaNomeEmUso(t *testing.T) {
	c := novoCenario(t)
	cenarioEm(t, c.pool) // o outro paciente tem um remédio de mesmo nome
	emUso := func() bool {
		t.Helper()
		usado, err := repository.New(c.pool).ParadaNomeEmUso(context.Background(),
			repository.ParadaNomeEmUsoParams{PacienteID: c.Paciente, RemedioID: c.remedio})
		if err != nil {
			t.Fatal(err)
		}
		return usado
	}
	c.outroRemedio(t, "Remédio fictício 2")
	c.parada(t, oitoHoras, time.Time{}, false)
	if emUso() {
		t.Error("nome livre saiu como repetido")
	}
	igual := c
	igual.remedio = c.outroRemedio(t, "  REMÉDIO Fictício ")
	if !emUso() {
		t.Error("nome repetido com outra caixa e espaço saiu como livre")
	}
	igual.parada(t, oitoHoras, time.Time{}, false)
	if emUso() {
		t.Error("o remédio parado contou como em uso")
	}
}

// RF-55 e RF-40: o parado sai da lista de remédios e da só se necessário, também na
// de ontem. Desfeita a parada, ele volta às duas.
func TestParadoForaDasListas(t *testing.T) {
	c := novoCenario(t)
	c.deveEntrar(t, `INSERT INTO prescricoes
		(id, paciente_id, remedio_id, serie_id, tipo, quantidade, intervalo_minimo_min, maximo_dia, inicio, autor_id)
		VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 'se_necessario', 1, 60, 3, '2026-02-01', $3)`,
		c.Paciente, c.remedio, c.Responsavel)
	emUso := c.outroRemedio(t, "Outro fictício")
	q, ctx := repository.New(c.pool), context.Background()
	conferir := func(quando string, remedios []uuid.UUID, avulsas int) {
		t.Helper()
		lista, err := q.RemedioListar(ctx, c.Paciente)
		if err != nil {
			t.Fatal(err)
		}
		ids := []uuid.UUID{}
		for _, r := range lista {
			ids = append(ids, r.ID)
		}
		if !slices.Equal(ids, remedios) {
			t.Errorf("%s: remédios = %v, esperado %v", quando, ids, remedios)
		}
		hoje := time.Date(2026, time.March, 2, 0, 0, 0, 0, time.UTC)
		for _, dia := range []time.Time{hoje.AddDate(0, 0, -1), hoje} {
			linhas, err := q.DoseSeNecessarioVigentes(ctx, repository.DoseSeNecessarioVigentesParams{
				PacienteID: c.Paciente, Dia: dia, Ate: dia.Add(27 * time.Hour), // meia-noite em UTC-3
			})
			if err != nil || len(linhas) != avulsas {
				t.Errorf("%s, dia %s: %d só se necessário, erro %v", quando, dia.Format(time.DateOnly), len(linhas), err)
			}
		}
	}
	conferir("em uso", []uuid.UUID{emUso, c.remedio}, 1)
	parada := c.parada(t, oitoHoras, time.Time{}, false)
	conferir("parado", []uuid.UUID{emUso}, 0)
	c.deveEntrar(t, `UPDATE paradas SET voltou_em = $2, voltou_por = $3, desfeita = true WHERE id = $1`,
		parada, oitoHoras.Add(time.Hour), c.Responsavel)
	c.deveEntrar(t, `UPDATE prescricoes SET encerrada_em = NULL, parada_id = NULL WHERE parada_id = $1`, parada)
	conferir("desfeita", []uuid.UUID{emUso, c.remedio}, 1)
}
