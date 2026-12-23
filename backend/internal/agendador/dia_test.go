package agendador

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/push"
)

// contar grava uma contagem de estoque, sem passar pela avaliação do movimento.
func (c *cenario) contar(quantidade string, quando time.Time) {
	c.t.Helper()
	c.executar(`INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, $4::text::numeric, 'contagem', $5, $6)`,
		uuid.New(), c.Paciente, c.remedio, quantidade, quando, c.Responsavel)
}

func (c *cenario) reposicao(situacao string, desde time.Time) uuid.UUID {
	c.t.Helper()
	id := uuid.New()
	c.executar(`INSERT INTO reposicoes (id, paciente_id, remedio_id, situacao, criada_em, situacao_desde)
		VALUES ($1, $2, $3, $4, $5, $5)`, id, c.Paciente, c.remedio, situacao, desde)
	return id
}

// frasco abre uma embalagem que vence no dia 2026-03-02+vence.
func (c *cenario) frasco(aberta time.Time, vence int) uuid.UUID {
	c.t.Helper()
	id := uuid.New()
	c.executar(`INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, vence_em, autor_id)
		VALUES ($1, $2, $3, $4, $5, $6)`, id, c.Paciente, c.remedio, aberta, diaCivil(em(vence, 12, 0), saoPaulo), c.Responsavel)
	return id
}

// seNecessario põe o remédio em uso sem gerar dose com horário.
func (c *cenario) seNecessario() {
	c.t.Helper()
	c.executar(`INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, intervalo_minimo_min, maximo_dia, inicio, autor_id)
		VALUES ($1, $2, $3, $1, 'se_necessario', 1, 60, 3, '2026-03-02', $4)`, uuid.New(), c.Paciente, c.remedio, c.Responsavel)
}

func (c *cenario) contagemDe(tabela, condicao string) int {
	c.t.Helper()
	var n int
	if err := c.pool.QueryRow(c.t.Context(), `SELECT count(*) FROM `+tabela+` WHERE paciente_id = $1 AND `+condicao, c.Paciente).Scan(&n); err != nil {
		c.t.Fatal(err)
	}
	return n
}

func TestResumoNaHora(t *testing.T) {
	c := novoCenario(t)
	c.passo(em(0, 19, 59)) // em UTC já são 22h59
	c.conferir(push.TipoResumoDoDia)
	c.passo(em(0, 20, 0))
	c.passo(em(0, 20, 1))
	c.passo(em(0, 23, 59)) // em UTC já é o dia seguinte
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
	c.passo(em(1, 19, 59))
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
	c.passo(em(1, 20, 0))
	c.conferir(push.TipoResumoDoDia, c.Responsavel, c.Responsavel)
}

func TestHoraConfigurada(t *testing.T) {
	c := novoCenario(t)
	c.executar(`UPDATE pacientes SET hora_resumo = '18:00' WHERE id = $1`, c.Paciente)
	c.passo(em(0, 17, 59))
	c.conferir(push.TipoResumoDoDia)
	c.passo(em(0, 18, 0))
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
	// Trocar a hora depois do aviso não gera outro no mesmo dia.
	c.executar(`UPDATE pacientes SET hora_resumo = '20:00' WHERE id = $1`, c.Paciente)
	c.passo(em(0, 20, 0))
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
}

func TestResumoNoFusoDoPaciente(t *testing.T) {
	c := novoCenario(t)
	c.executar(`UPDATE pacientes SET fuso = 'America/Manaus' WHERE id = $1`, c.Paciente)
	c.passo(em(0, 20, 0)) // 19h em Manaus
	c.conferir(push.TipoResumoDoDia)
	c.passo(em(0, 21, 0))
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
}

func TestResumoDepoisDeParada(t *testing.T) { // compensa no mesmo dia, e não no seguinte
	c := novoCenario(t)
	c.passo(em(1, 0, 5)) // parado desde antes das 20h da véspera
	c.conferir(push.TipoResumoDoDia)
	c.passo(em(1, 22, 30))
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
}

func TestReposicaoParada(t *testing.T) { // RF-09
	c := novoCenario(t)
	c.fixa("08:00")
	id := c.reposicao("aberta", em(0, 15, 0))
	c.passo(em(3, 14, 59))
	c.conferir(push.TipoReposicaoParada)
	c.passo(em(3, 15, 0))
	c.passo(em(3, 15, 1))
	c.passo(em(5, 15, 0))
	c.conferir(push.TipoReposicaoParada, c.Responsavel)

	// A situação nova conta os três dias dela, e avisa uma vez.
	c.executar(`UPDATE reposicoes SET situacao = 'receita_solicitada', situacao_desde = $2 WHERE id = $1`, id, em(5, 16, 0))
	c.passo(em(8, 15, 59))
	c.conferir(push.TipoReposicaoParada, c.Responsavel)
	c.passo(em(8, 16, 0))
	c.passo(em(8, 16, 1))
	c.conferir(push.TipoReposicaoParada, c.Responsavel, c.Responsavel)
}

func TestReposicaoParadaEsperaAManha(t *testing.T) {
	c := novoCenario(t)
	c.fixa("08:00")
	c.reposicao("aberta", em(0, 3, 0))
	c.passo(em(3, 9, 59))
	c.conferir(push.TipoReposicaoParada)
	c.passo(em(3, 10, 0))
	c.conferir(push.TipoReposicaoParada, c.Responsavel)
}

func TestReposicaoFechadaNaoAvisa(t *testing.T) {
	for _, situacao := range []string{"comprada", "dispensada"} {
		t.Run(situacao, func(t *testing.T) {
			c := novoCenario(t)
			c.reposicao(situacao, em(0, 8, 0))
			c.passo(em(4, 12, 0))
			c.conferir(push.TipoReposicaoParada)
		})
	}
}

// RF-09: a avaliação do dia dispensa a reposição do remédio que saiu de uso, e
// ela não chega a avisar que está parada.
func TestReposicaoDeRemedioSemUso(t *testing.T) {
	c := novoCenario(t)
	c.reposicao("aberta", em(0, 8, 0))
	c.passo(em(3, 10, 0))
	c.conferir(push.TipoReposicaoParada)
	if n := c.contagemDe("reposicoes", "situacao = 'dispensada'"); n != 1 {
		t.Errorf("%d reposições dispensadas, esperada 1", n)
	}
}

func TestFrascoVencendo(t *testing.T) { // RF-38
	c := novoCenario(t)
	c.seNecessario()
	c.frasco(em(0, 8, 0), 28)
	c.passo(em(24, 23, 59))
	c.passo(em(25, 9, 59))
	c.conferir(push.TipoFrascoVencendo)
	c.passo(em(25, 10, 0))
	c.conferir(push.TipoFrascoVencendo, c.Responsavel)
	c.passo(em(25, 10, 1))
	c.passo(em(26, 10, 0))
	c.passo(em(28, 10, 0))
	c.conferir(push.TipoFrascoVencendo, c.Responsavel)
}

func TestValidadeCurta(t *testing.T) { // RF-38: já nasce a menos de três dias do fim
	c := novoCenario(t)
	c.seNecessario()
	c.passo(em(0, 6, 59))
	c.frasco(em(0, 7, 0), 2)
	c.passo(em(0, 7, 0))
	c.conferir(push.TipoFrascoVencendo, c.Responsavel)
	c.passo(em(0, 10, 0))
	c.passo(em(1, 10, 0))
	c.conferir(push.TipoFrascoVencendo, c.Responsavel)
}

func TestFrascoDepoisDeParada(t *testing.T) { // o recém-vencido ainda avisa, e o antigo não
	for vence, avisa := range map[int]bool{9: true, 7: true, 6: false} {
		c := novoCenario(t)
		c.seNecessario()
		c.frasco(em(0, 8, 0), vence)
		c.passo(em(10, 12, 0))
		if n := c.contagemDe("notificacoes", "tipo = 'frasco_vencendo'"); (n == 1) != avisa {
			t.Errorf("vencido há %d dias: %d avisos", 10-vence, n)
		}
	}
}

func TestFrascoQueNaoAvisa(t *testing.T) {
	casos := map[string]func(c *cenario){
		"encerrado": func(c *cenario) {
			c.seNecessario()
			c.executar(`UPDATE embalagens_abertas SET encerrada_em = $2 WHERE id = $1`, c.frasco(em(0, 8, 0), 5), em(1, 8, 0))
		},
		"sem validade": func(c *cenario) {
			c.seNecessario()
			c.executar(`UPDATE embalagens_abertas SET vence_em = NULL WHERE id = $1`, c.frasco(em(0, 8, 0), 5))
		},
		"sem prescrição": func(c *cenario) { c.frasco(em(0, 8, 0), 5) },
		"prescrição no fim": func(c *cenario) {
			c.seNecessario()
			c.executar(`UPDATE prescricoes SET fim = '2026-03-05'`)
			c.frasco(em(0, 8, 0), 5)
		},
		"prescrição trocada": func(c *cenario) {
			c.seNecessario()
			c.executar(`UPDATE prescricoes SET encerrada_em = $1`, em(1, 8, 0))
			c.frasco(em(0, 8, 0), 5)
		},
		"prescrição que nunca valeu": func(c *cenario) {
			c.seNecessario()
			c.executar(`UPDATE prescricoes SET inicio = '2026-03-08', fim = '2026-03-07'`)
			c.frasco(em(0, 8, 0), 6)
		},
		"prescrição depois do vencimento": func(c *cenario) {
			c.seNecessario()
			c.executar(`UPDATE prescricoes SET inicio = '2026-03-08'`)
			c.frasco(em(0, 8, 0), 5)
		},
	}
	for nome, preparar := range casos {
		t.Run(nome, func(t *testing.T) {
			c := novoCenario(t)
			preparar(c)
			c.passo(em(4, 12, 0))
			c.conferir(push.TipoFrascoVencendo)
		})
	}
}

func TestAvaliacaoDiaria(t *testing.T) { // RF-09
	c := novoCenario(t)
	c.fixa("08:00")
	c.contar("8", em(0, 7, 0)) // 0,5 por dia: hoje não entra no prazo de 10 dias
	c.passo(em(0, 12, 0))
	c.conferir(push.TipoReposicaoAberta)
	c.passo(em(20, 9, 59))
	c.conferir(push.TipoReposicaoAberta)
	// A prescrição ganha outra dose por dia, sem movimento e sem avaliação.
	c.executar(`UPDATE prescricoes SET horarios = '{08:00,20:00}'`)
	c.passo(em(20, 10, 0))
	c.passo(em(20, 10, 1))
	c.passo(em(21, 10, 0))
	c.conferir(push.TipoReposicaoAberta, append(c.Cuidadoras[:], c.Responsavel)...)
	if n := c.contagemDe("reposicoes", "situacao = 'aberta'"); n != 1 {
		t.Errorf("%d reposições abertas, esperada 1", n)
	}
}

func TestAvaliacaoUmaVezPorDia(t *testing.T) {
	c := novoCenario(t)
	c.fixa("08:00")
	c.contar("100", em(0, 7, 0))
	c.passo(em(0, 14, 0)) // parado às 10h, compensa no mesmo dia
	c.contar("1", em(0, 15, 0))
	c.passo(em(0, 15, 1))
	c.passo(em(0, 23, 59))
	c.passo(em(1, 9, 59))
	c.conferir(push.TipoReposicaoAberta) // a conta não se repetiu
	c.passo(em(1, 10, 0))
	c.conferir(push.TipoReposicaoAberta, append(c.Cuidadoras[:], c.Responsavel)...)
}

// Um remédio que falha não impede os outros, e tenta de novo no passo seguinte.
func TestErroNumRemedio(t *testing.T) {
	saida := capturarLog(t)
	c := novoCenario(t)
	c.fixa("08:00")
	quebrado := c.remedio
	for range 4 {
		c.remedio = uuid.New()
		c.executar(`INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
			VALUES ($1, $2, $3, 'ml', 'oral', 30, false, 10)`, c.remedio, c.Paciente, nomeDoRemedio)
		c.fixa("08:00")
		if bytes.Compare(c.remedio[:], quebrado[:]) < 0 {
			quebrado = c.remedio // o primeiro que o passo avalia
		}
	}
	c.executar(`CREATE FUNCTION quebrar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '` + nomeDoRemedio + `'; END $$`)
	c.executar(`CREATE TRIGGER quebrar BEFORE INSERT ON reposicoes FOR EACH ROW
		WHEN (NEW.remedio_id = '` + quebrado.String() + `') EXECUTE FUNCTION quebrar()`)
	c.agora = em(0, 10, 0)
	err := c.ag.Passo(t.Context())
	if err == nil {
		t.Error("o passo escondeu a falha")
	}
	if n := c.contagemDe("reposicoes", "true"); n != 4 {
		t.Errorf("%d reposições, esperadas 4", n)
	}
	if log := saida(); !strings.Contains(log, "avaliacao") || strings.Contains(log, nomeDoRemedio) {
		t.Errorf("log = %s", log)
	}
	c.executar(`DROP TRIGGER quebrar ON reposicoes`)
	c.passo(em(0, 10, 1))
	if n := c.contagemDe("reposicoes", "true"); n != 5 {
		t.Errorf("%d reposições depois da nova tentativa, esperadas 5", n)
	}
}

func TestRemedioTravado(t *testing.T) { // quem segura um remédio não segura o passo
	c := novoCenario(t)
	c.fixa("08:00")
	tx, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	if _, err := tx.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE`, c.remedio); err != nil {
		t.Fatal(err)
	}
	c.agora = em(0, 20, 0)
	inicio := time.Now()
	if err := c.ag.Passo(t.Context()); err == nil {
		t.Error("o passo escondeu a falha")
	}
	if d := time.Since(inicio); d > 10*time.Second {
		t.Errorf("o passo esperou %v pelo remédio", d)
	}
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
	if err := tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	c.passo(em(0, 20, 1))
	c.conferir(push.TipoReposicaoAberta, append(c.Cuidadoras[:], c.Responsavel)...)
}

func TestPlantaoVencido(t *testing.T) { // RF-11
	c := novoCenario(t)
	c.executar(`INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, $3)`, c.Paciente, c.Cuidadoras[0], em(0, 8, 0))
	c.passo(em(1, 7, 59))
	if n := c.contagemDe("plantoes", "fim IS NULL"); n != 1 {
		t.Error("o plantão terminou antes de 24 horas")
	}
	c.passo(em(1, 8, 5))
	if n := c.contagemDe("plantoes", "fim = inicio + interval '24 hours'"); n != 1 {
		t.Error("o plantão com 24 horas continua aberto")
	}
}

func TestFalhaNoPlantaoNaoImpedeAvisos(t *testing.T) {
	c := novoCenario(t)
	c.executar(`ALTER TABLE plantoes ADD CONSTRAINT quebrada CHECK (fim IS NULL)`)
	c.executar(`INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, $3)`, c.Paciente, c.Cuidadoras[0], em(0, 8, 0))
	c.agora = em(1, 20, 0)
	if err := c.ag.Passo(t.Context()); err == nil {
		t.Error("o passo escondeu a falha")
	}
	c.conferir(push.TipoResumoDoDia, c.Responsavel)
}

// O lembrete de dose de todas as famílias sai antes de qualquer outra rotina.
func TestDosesAntesDoResto(t *testing.T) {
	f := tresFamilias(t)
	var ordem []string
	anotar := func(nome string) []rotina {
		return []rotina{{nome, func(context.Context, pgx.Tx, paciente, time.Time) error {
			ordem = append(ordem, nome)
			return nil
		}}}
	}
	f[0].ag.urgentes, f[0].ag.rotinas = anotar("dose"), anotar("resto")
	f[0].passo(em(0, 8, 0))
	if obtida := strings.Join(ordem, " "); obtida != "dose dose dose resto resto resto" {
		t.Errorf("ordem = %s", obtida)
	}
}
