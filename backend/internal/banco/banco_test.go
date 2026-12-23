package banco_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

var oitoHoras = time.Date(2026, time.March, 2, 11, 0, 0, 0, time.UTC)

// cenario é uma família com um remédio e uma prescrição de 8h e 20h.
type cenario struct {
	testebanco.FamiliaFicticia
	pool       *pgxpool.Pool
	remedio    uuid.UUID
	prescricao uuid.UUID
}

func novoCenario(t *testing.T) cenario {
	t.Helper()
	return cenarioEm(t, testebanco.Novo(t))
}

func cenarioEm(t *testing.T, pool *pgxpool.Pool) cenario {
	t.Helper()
	c := cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool, remedio: uuid.New(), prescricao: uuid.New()}
	c.deveEntrar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio fictício', 'comprimido', 'oral', 30, false, 10)`, c.remedio, c.Paciente)
	c.deveEntrar(t, inserirPrescricao, c.prescricao, c.Paciente, c.remedio, uuid.New(), c.Responsavel)
	return c
}

const inserirPrescricao = `INSERT INTO prescricoes
	(id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
	VALUES ($1, $2, $3, $4, 'fixa', 1, '{08:00,20:00}', '2026-03-02', $5)`

func (c cenario) executar(sql string, args ...any) error {
	_, err := c.pool.Exec(context.Background(), sql, args...)
	return err
}

func (c cenario) deveEntrar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if err := c.executar(sql, args...); err != nil {
		t.Fatalf("deveria entrar: %v", err)
	}
}

// dose grava um relato da dose das 8h. Resultado `dada` leva quantidade.
func (c cenario) dose(id uuid.UUID, resultado string, conflitoCom *uuid.UUID) error {
	var quantidade *decimal.Decimal
	if resultado == "dada" {
		um := decimal.NewFromInt(1)
		quantidade = &um
	}
	return c.executar(`INSERT INTO registros
		(id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id, prevista_para, resultado, quantidade, conflito_com)
		VALUES ($1, $2, 'dose', $3, $4, '2026-03-02', $5, $6, $4, $7, $8, $9)`,
		id, c.Paciente, c.Cuidadoras[0], oitoHoras, c.remedio, c.prescricao, resultado, quantidade, conflitoCom)
}

// deveViolar confere o nome da regra: outro erro qualquer não prova nada.
func deveViolar(t *testing.T, err error, regra string) {
	t.Helper()
	var pg *pgconn.PgError
	if !errors.As(err, &pg) {
		t.Fatalf("erro = %v, esperada violação de %s", err, regra)
	}
	if pg.ConstraintName != regra {
		t.Fatalf("violou %q (%s), esperada %q", pg.ConstraintName, pg.Message, regra)
	}
}

func TestMigrarDuasVezes(t *testing.T) {
	pool := testebanco.Novo(t) // já migrado uma vez
	ctx := context.Background()
	retrato := func() string {
		var s string
		err := pool.QueryRow(ctx, `SELECT
			(SELECT string_agg(table_name || '.' || column_name || ':' || data_type, ',' ORDER BY table_name, ordinal_position)
				FROM information_schema.columns WHERE table_schema = 'public')
			|| (SELECT string_agg(version_id || '@' || tstamp, ',' ORDER BY id) FROM goose_db_version)`).Scan(&s)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	antes := retrato()
	if err := banco.Migrar(ctx, pool.Config().ConnString()); err != nil {
		t.Fatalf("segunda migração: %v", err)
	}
	if depois := retrato(); depois != antes {
		t.Fatalf("a segunda migração alterou o banco:\nantes  %s\ndepois %s", antes, depois)
	}
}

func TestTelefoneUnico(t *testing.T) {
	c := cenario{pool: testebanco.Novo(t)}
	const sql = `INSERT INTO usuarios (nome, telefone, senha_hash) VALUES ('Fulana', $1, 'x')`
	c.deveEntrar(t, sql, "+5500000000000")
	deveViolar(t, c.executar(sql, "+5500000000000"), "usuarios_telefone_unico")
	deveViolar(t, c.executar(sql, "00000000000"), "usuarios_telefone_e164")
}

// RF-05: a regra do banco é a última defesa contra a baixa dupla.
func TestUmaDoseDadaValida(t *testing.T) {
	c := novoCenario(t)
	primeira := uuid.New()
	if err := c.dose(primeira, "dada", nil); err != nil {
		t.Fatal(err)
	}
	deveViolar(t, c.dose(uuid.New(), "dada", nil), "registros_uma_dose_dada")

	// Anulada, a dose libera a chave.
	c.deveEntrar(t, `UPDATE registros SET anulado_em = now(), anulado_por = $2, anulado_motivo = 'engano' WHERE id = $1`,
		primeira, c.Responsavel)
	if err := c.dose(uuid.New(), "dada", nil); err != nil {
		t.Fatalf("dose depois da anulação: %v", err)
	}
}

func TestRecusaForaDaRegra(t *testing.T) {
	c := novoCenario(t)
	for range 2 {
		if err := c.dose(uuid.New(), "recusada", nil); err != nil {
			t.Fatal(err)
		}
	}
}

func TestConflitoForaDaRegra(t *testing.T) {
	c := novoCenario(t)
	primeira := uuid.New()
	if err := c.dose(primeira, "dada", nil); err != nil {
		t.Fatal(err)
	}
	if err := c.dose(uuid.New(), "dada", &primeira); err != nil {
		t.Fatalf("segundo relato em conflito: %v", err)
	}
}

func TestUmPlantaoAberto(t *testing.T) {
	c := novoCenario(t)
	const sql = `INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, now())`
	c.deveEntrar(t, sql, c.Paciente, c.Cuidadoras[0])
	deveViolar(t, c.executar(sql, c.Paciente, c.Cuidadoras[1]), "plantoes_um_aberto")
	c.deveEntrar(t, `UPDATE plantoes SET fim = now()`)
	c.deveEntrar(t, sql, c.Paciente, c.Cuidadoras[1])
}

// RF-09: `aberta` e `receita_solicitada` contam como em curso.
func TestUmaReposicaoEmCurso(t *testing.T) {
	c := novoCenario(t)
	const sql = `INSERT INTO reposicoes (paciente_id, remedio_id, situacao) VALUES ($1, $2, $3)`
	c.deveEntrar(t, sql, c.Paciente, c.remedio, "comprada")
	c.deveEntrar(t, sql, c.Paciente, c.remedio, "dispensada")
	c.deveEntrar(t, sql, c.Paciente, c.remedio, "receita_solicitada")
	deveViolar(t, c.executar(sql, c.Paciente, c.remedio, "aberta"), "reposicoes_uma_em_curso")
}

// RF-38
func TestUmaEmbalagemEmUso(t *testing.T) {
	c := novoCenario(t)
	const sql = `INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, autor_id)
		VALUES (gen_random_uuid(), $1, $2, now(), $3)`
	c.deveEntrar(t, sql, c.Paciente, c.remedio, c.Cuidadoras[0])
	deveViolar(t, c.executar(sql, c.Paciente, c.remedio, c.Cuidadoras[1]), "embalagens_abertas_uma_em_uso")
	c.deveEntrar(t, `UPDATE embalagens_abertas SET encerrada_em = now()`)
	c.deveEntrar(t, sql, c.Paciente, c.remedio, c.Cuidadoras[1])
}

// RF-26
func TestRedefinicaoExigeDestino(t *testing.T) {
	c := novoCenario(t)
	const sql = `INSERT INTO convites (paciente_id, codigo_hash, tipo, papel, usuario_destino_id, expira_em, autor_id)
		VALUES ($1, $2, $3, $4, $5, now() + interval '48 hours', $6)`
	deveViolar(t, c.executar(sql, c.Paciente, []byte("a"), "redefinicao", nil, nil, c.Responsavel), "convites_destino_por_tipo")
	c.deveEntrar(t, sql, c.Paciente, []byte("b"), "redefinicao", nil, c.Cuidadoras[0], c.Responsavel)
	c.deveEntrar(t, sql, c.Paciente, []byte("c"), "entrada", "cuidadora", nil, c.Responsavel)
}

// RF-19: a troca aponta a antiga para a nova antes de inserir a nova. Na ordem
// inversa, a série teria duas prescrições sem substituta.
func TestTrocaDePrescricao(t *testing.T) {
	c := novoCenario(t)
	ctx := context.Background()
	var serie uuid.UUID
	if err := c.pool.QueryRow(ctx, `SELECT serie_id FROM prescricoes WHERE id = $1`, c.prescricao).Scan(&serie); err != nil {
		t.Fatal(err)
	}
	deveViolar(t, c.executar(inserirPrescricao, uuid.New(), c.Paciente, c.remedio, serie, c.Responsavel),
		"prescricoes_uma_sem_substituta")

	const substituir = `UPDATE prescricoes SET substituida_por = $2 WHERE id = $1`
	nova := uuid.New()
	err := banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, substituir, c.prescricao, nova); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, inserirPrescricao, nova, c.Paciente, c.remedio, serie, c.Responsavel)
		return err
	})
	if err != nil {
		t.Fatalf("troca: %v", err)
	}
	deveViolar(t, c.executar(substituir, nova, uuid.New()), "prescricoes_substituta_do_remedio")
}

// RF-06: um registro baixa uma vez e devolve uma vez, com o sinal do motivo.
func TestMovimentoPorRegistro(t *testing.T) {
	c := novoCenario(t)
	registro := uuid.New()
	if err := c.dose(registro, "dada", nil); err != nil {
		t.Fatal(err)
	}
	mover := func(motivo, quantidade string, registro *uuid.UUID) error {
		return c.executar(`INSERT INTO movimentos_estoque
			(id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, autor_id)
			VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)`,
			c.Paciente, c.remedio, decimal.RequireFromString(quantidade), motivo, registro, oitoHoras, c.Cuidadoras[0])
	}
	for _, m := range []struct{ motivo, quantidade string }{{"dose", "-0.5"}, {"devolucao", "0.5"}} {
		if err := mover(m.motivo, m.quantidade, &registro); err != nil {
			t.Fatal(err)
		}
		deveViolar(t, mover(m.motivo, m.quantidade, &registro), "movimentos_estoque_um_por_registro")
	}
	deveViolar(t, mover("dose", "0.5", &registro), "movimentos_estoque_sinal")
	deveViolar(t, mover("entrada", "-1", nil), "movimentos_estoque_sinal")
	deveViolar(t, mover("dose", "-1", nil), "movimentos_estoque_registro_por_motivo")
	if err := mover("contagem", "0", nil); err != nil {
		t.Fatalf("contagem zerada: %v", err)
	}

	var soma decimal.Decimal
	err := c.pool.QueryRow(context.Background(), `SELECT sum(quantidade) FROM movimentos_estoque WHERE motivo = 'dose'`).Scan(&soma)
	if err != nil || !soma.Equal(decimal.RequireFromString("-0.5")) {
		t.Fatalf("soma = %s, erro = %v", soma, err)
	}
}

// RF-02: item de um paciente não entra em linha de outro.
func TestItemDeOutroPaciente(t *testing.T) {
	c := novoCenario(t)
	outro := cenarioEm(t, c.pool)
	misturado := c
	misturado.remedio = outro.remedio
	misturado.prescricao = outro.prescricao
	deveViolar(t, misturado.dose(uuid.New(), "dada", nil), "registros_remedio_do_paciente")

	misturado = c
	misturado.prescricao = outro.prescricao
	deveViolar(t, misturado.dose(uuid.New(), "dada", nil), "registros_prescricao_do_remedio")
}

func TestListasFechadas(t *testing.T) {
	c := novoCenario(t)
	for _, caso := range []struct{ nome, sql, regra string }{
		{"papel", `UPDATE membros SET papel = 'medico'`, "membros_papel_valido"},
		{"situação do membro", `UPDATE membros SET situacao = 'x'`, "membros_situacao_valida"},
		{"unidade", `UPDATE remedios SET unidade = 'mg'`, "remedios_unidade_valida"},
		{"via", `UPDATE remedios SET via = 'boca'`, "remedios_via_valida"},
		{"tipo da prescrição", `UPDATE prescricoes SET tipo = 'x'`, "prescricoes_tipo_valido"},
		{"horário", `UPDATE prescricoes SET horarios = '{08:00,24:00}'`, "prescricoes_horarios_validos"},
		{"horário nulo", `UPDATE prescricoes SET horarios = '{08:00,NULL}'`, "prescricoes_horarios_validos"},
		{"horário repetido", `UPDATE prescricoes SET horarios = '{08:00,08:00}'`, "prescricoes_horarios_validos"},
		{"primeiro dia", `UPDATE prescricoes SET horarios_primeiro_dia = '{09:00}'`, "prescricoes_primeiro_dia_contido"},
		{"dia da semana", `UPDATE prescricoes SET dias_semana = '{7}'`, "prescricoes_dias_semana_validos"},
		{"dia repetido", `UPDATE prescricoes SET dias_semana = '{1,1}'`, "prescricoes_dias_semana_validos"},
		{"dia nulo", `UPDATE prescricoes SET dias_semana = '{1,NULL}'`, "prescricoes_dias_semana_validos"},
		{"nenhum dia", `UPDATE prescricoes SET dias_semana = '{}'`, "prescricoes_dias_semana_validos"},
		{"fixa sem quantidade", `UPDATE prescricoes SET quantidade = NULL`, "prescricoes_campos_do_tipo"},
		{"variável sem referência", `UPDATE prescricoes SET tipo = 'variavel', quantidade = NULL`, "prescricoes_campos_do_tipo"},
		{"se necessário com horário", `UPDATE prescricoes SET tipo = 'se_necessario', intervalo_minimo_min = 360, maximo_dia = 4`, "prescricoes_campos_do_tipo"},
		{"hora do resumo", `UPDATE pacientes SET hora_resumo = '25:00'`, "pacientes_hora_resumo_valida"},
	} {
		t.Run(caso.nome, func(t *testing.T) { deveViolar(t, c.executar(caso.sql), caso.regra) })
	}
}

func TestDoseCompleta(t *testing.T) {
	c := novoCenario(t)
	deveViolar(t, c.dose(uuid.New(), "talvez", nil), "registros_resultado_valido")
	const semDose = `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia)
		VALUES (gen_random_uuid(), $1, $3, $2, now(), '2026-03-02')`
	deveViolar(t, c.executar(semDose, c.Paciente, c.Cuidadoras[0], "dose"), "registros_campos_da_dose")
	deveViolar(t, c.executar(semDose, c.Paciente, c.Cuidadoras[0], "passeio"), "registros_tipo_valido")
	c.deveEntrar(t, semDose, c.Paciente, c.Cuidadoras[0], "sono")

	id := uuid.New()
	if err := c.dose(id, "dada", nil); err != nil {
		t.Fatal(err)
	}
	deveViolar(t, c.executar(`UPDATE registros SET quantidade = NULL WHERE id = $1`, id), "registros_campos_da_dose")
	deveViolar(t, c.executar(`UPDATE registros SET anulado_em = now(), anulado_por = $2, anulado_motivo = ' ' WHERE id = $1`,
		id, c.Responsavel), "registros_anulacao_completa")
	deveViolar(t, c.executar(`UPDATE registros SET conflito_resolucao = 'mesma_dose' WHERE id = $1`, id),
		"registros_resolucao_completa")
	deveViolar(t, c.executar(`UPDATE registros SET conflito_resolucao = 'mesma_dose',
		conflito_resolvido_por = $2, conflito_resolvido_em = now() WHERE id = $1`, id, c.Responsavel),
		"registros_resolucao_exige_conflito")
}

// lerUma lê a única linha da tabela no tipo que o `sqlc` gerou.
func lerUma[T any](t *testing.T, pool *pgxpool.Pool, tabela string) T {
	t.Helper()
	linhas, err := pool.Query(context.Background(), `SELECT * FROM `+tabela)
	if err != nil {
		t.Fatal(err)
	}
	linha, err := pgx.CollectExactlyOneRow(linhas, pgx.RowToStructByPos[T])
	if err != nil {
		t.Fatal(err)
	}
	return linha
}

// Os tipos do `sqlc.yaml` precisam ler e gravar o que o banco guarda.
func TestTiposGerados(t *testing.T) {
	c := novoCenario(t)
	p := lerUma[repository.Prescricao](t, c.pool, "prescricoes")
	if p.Quantidade == nil || !p.Quantidade.Equal(decimal.NewFromInt(1)) || p.ReferenciaDia != nil {
		t.Fatalf("quantidade = %v, referencia_dia = %v", p.Quantidade, p.ReferenciaDia)
	}
	// Nulo mantém os horários comuns no primeiro dia. Vazio deixa o dia sem dose.
	if p.HorariosPrimeiroDia != nil {
		t.Fatalf("horarios_primeiro_dia nulo virou %#v", p.HorariosPrimeiroDia)
	}
	c.deveEntrar(t, `UPDATE prescricoes SET horarios_primeiro_dia = $1`, []string{})
	if p = lerUma[repository.Prescricao](t, c.pool, "prescricoes"); p.HorariosPrimeiroDia == nil {
		t.Fatal("horarios_primeiro_dia vazio virou nulo")
	}

	c.deveEntrar(t, `INSERT INTO alteracoes
		(paciente_id, remedio_id, autor_id, motivo, item_tipo, item_id, valor_antigo, valor_novo)
		VALUES ($1, $2, $3, 'cadastro', 'remedio', $2, $4, $5)`,
		c.Paciente, c.remedio, c.Responsavel, json.RawMessage(nil), json.RawMessage(`{"quantidade":"0.5"}`))
	a := lerUma[repository.Alteracao](t, c.pool, "alteracoes")
	if a.ValorAntigo != nil || !json.Valid(a.ValorNovo) {
		t.Fatalf("valor_antigo = %s, valor_novo = %s", a.ValorAntigo, a.ValorNovo)
	}
}

func TestEmTransacaoDesfaz(t *testing.T) {
	pool := testebanco.Novo(t)
	ctx := context.Background()
	falha := errors.New("falha depois da escrita")
	err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO pacientes (nome) VALUES ('Pessoa fictícia')`); err != nil {
			return err
		}
		return falha
	})
	if !errors.Is(err, falha) {
		t.Fatalf("erro = %v", err)
	}
	var total int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pacientes`).Scan(&total); err != nil || total != 0 {
		t.Fatalf("total = %d, erro = %v", total, err)
	}
}

func TestSaude(t *testing.T) {
	if _, err := repository.New(testebanco.Novo(t)).SaudeBanco(context.Background()); err != nil {
		t.Fatal(err)
	}
}

// O banco do teste some no fim, e duas famílias cabem no mesmo banco.
func TestBancoDeTesteIsolado(t *testing.T) {
	var nome string
	t.Run("cria", func(t *testing.T) {
		pool := testebanco.Novo(t)
		a, b := testebanco.Familia(t, pool), testebanco.Familia(t, pool)
		if a.Paciente == b.Paciente {
			t.Fatal("as duas famílias têm o mesmo paciente")
		}
		nome = pool.Config().ConnConfig.Database
	})
	ctx := context.Background()
	pool, err := banco.Conectar(ctx, os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	var existe bool
	err = pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)`, nome).Scan(&existe)
	if err != nil || existe {
		t.Fatalf("o banco %s ficou para trás (erro: %v)", nome, err)
	}
}

func TestConectarNaoVazaSenha(t *testing.T) {
	const url = "postgres://u:segredo-ficticio@127.0.0.1:1/x?sslmode=disable&connect_timeout=1"
	for nome, err := range map[string]error{
		"Conectar": func() error { _, err := banco.Conectar(context.Background(), url); return err }(),
		"Migrar":   banco.Migrar(context.Background(), url),
	} {
		if err == nil {
			t.Fatalf("%s: conectou numa porta fechada", nome)
		}
		if strings.Contains(err.Error(), "segredo-ficticio") {
			t.Fatalf("%s: o erro traz a senha do banco", nome)
		}
	}
}
