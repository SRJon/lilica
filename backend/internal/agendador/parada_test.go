package agendador

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// parar deixa o remédio parado desde `quando`.
func (c *cenario) parar(quando time.Time) uuid.UUID {
	c.t.Helper()
	return testebanco.Parada(c.t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: c.remedio, Autor: c.Responsavel, Em: quando,
	})
}

// desfazer grava uma parada já desfeita. O mesmo autor para e desfaz.
func (c *cenario) desfazer(autor uuid.UUID, parou, voltou time.Time) uuid.UUID {
	c.t.Helper()
	return testebanco.Parada(c.t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: c.remedio, Autor: autor, Em: parou, VoltouEm: voltou, Desfeita: true,
	})
}

// voltarComDoseNova grava uma parada que voltou sem desfazer. A dose nova entra depois
// desta chamada, ou a parada a encerraria também.
func (c *cenario) voltarComDoseNova(parou, voltou time.Time) uuid.UUID {
	c.t.Helper()
	return testebanco.Parada(c.t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: c.remedio, Autor: c.Responsavel, Em: parou, VoltouEm: voltou,
	})
}

// trocarDeRemedio cadastra outro remédio, que passa a ser o do cenário.
func (c *cenario) trocarDeRemedio() {
	c.t.Helper()
	c.remedio = uuid.New()
	c.executar(`INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Outro Remédio Fictício', 'ml', 'oral', 30, false, 10)`, c.remedio, c.Paciente)
}

func (c *cenario) anular(registro uuid.UUID, quando time.Time) {
	c.t.Helper()
	c.executar(`UPDATE registros SET anulado_em = $2, anulado_por = $3, anulado_motivo = 'Engano' WHERE id = $1`,
		registro, quando, c.Responsavel)
}

func (c *cenario) equipe() []uuid.UUID {
	return append([]uuid.UUID{c.Responsavel}, c.Cuidadoras[:]...)
}

// conferirDose compara as vezes que cada aviso comum de dose saiu para o público dele.
func (c *cenario) conferirDose(lembretes, atrasos, semRegistro int) {
	c.t.Helper()
	c.conferir(push.TipoLembreteDose, slices.Repeat(c.Cuidadoras[:], lembretes)...)
	c.conferir(push.TipoDoseAtrasada, slices.Repeat(c.Cuidadoras[:], atrasos)...)
	c.conferir(push.TipoDoseSemRegistro, slices.Repeat([]uuid.UUID{c.Responsavel}, semRegistro)...)
}

// conferirChave exige um `conferir_parada` por pessoa com o id daquela parada na chave.
func (c *cenario) conferirChave(parada uuid.UUID) {
	c.t.Helper()
	for _, pessoa := range c.equipe() {
		var n int
		err := c.pool.QueryRow(context.Background(), `SELECT count(*) FROM notificacoes
			WHERE paciente_id = $1 AND destinatario_id = $2 AND tipo = $3 AND right(chave, 37) = ':' || $4::text`,
			c.Paciente, pessoa, string(push.TipoConferirParada), parada.String()).Scan(&n)
		if err != nil {
			c.t.Fatal(err)
		}
		if n != 1 {
			c.t.Errorf("a parada %s avisou %s %d vezes, esperado 1", parada, pessoa, n)
		}
	}
}

// conferirMotivo garante que a dose está em `conferir_antes` pelo motivo que o teste
// supõe. Sem isso, o teste do aviso passaria com a dose só pendente.
func (c *cenario) conferirMotivo(prescricao uuid.UUID, prevista, agora time.Time, motivo string) {
	c.t.Helper()
	var doses []dose.DoseDoDia
	err := banco.EmTransacao(context.Background(), c.pool, func(tx pgx.Tx) error {
		var err error
		m := acesso.Membro{Paciente: c.Paciente, Fuso: saoPaulo}
		doses, err = dose.DoDia(context.Background(), tx, m, diaCivil(prevista, saoPaulo), agora)
		return err
	})
	if err != nil {
		c.t.Fatal(err)
	}
	for _, d := range doses {
		if d.Prescricao != prescricao || !d.PrevistaPara.Equal(prevista) {
			continue
		}
		if d.Situacao != dose.ConferirAntes || d.ConferirPor != motivo {
			c.t.Errorf("dose de %s em %q por %q, esperado %q por %q", prevista, d.Situacao, d.ConferirPor, dose.ConferirAntes, motivo)
		}
		return
	}
	c.t.Errorf("a dose de %s não está na lista", prevista)
}

func TestParadoSemAviso(t *testing.T) { // RF-40
	t.Run("hoje e ontem", func(t *testing.T) {
		c := novoCenario(t)
		c.fixa("08:00", "22:00")
		c.parar(em(1, 8, 5))
		for _, minuto := range []int{6, 20, 35} {
			c.passo(em(1, 8, minuto))
		}
		c.conferirNenhum()
		c.passo(em(1, 22, 0))
		c.passo(em(1, 22, 30))
		c.conferirDose(0, 0, 0)
		c.conferir(push.TipoConferirParada)
	})
	t.Run("23h com parada à 0h10", func(t *testing.T) {
		c := novoCenario(t)
		c.fixa("23:00")
		c.parar(em(1, 0, 10))
		c.passo(em(1, 0, 11))
		c.passo(em(1, 0, 30))
		c.conferirNenhum()
	})
	t.Run("volta com dose nova", func(t *testing.T) { // a antiga segue calada, e a nova avisa
		c := novoCenario(t)
		c.fixa("08:00", "22:00")
		c.voltarComDoseNova(em(1, 8, 5), em(1, 9, 0))
		c.fixaDesde(em(1, 9, 0), "12:00")
		c.passo(em(1, 9, 20))
		c.conferirNenhum()
		c.passo(em(1, 12, 0))
		c.conferirDose(1, 0, 0)
		c.conferir(push.TipoConferirParada)
	})
}

func TestConferirParada(t *testing.T) { // RF-59: vai a toda a equipe, e quem desfez também recebe
	for _, papel := range []string{"responsavel", "cuidadora"} {
		t.Run(papel, func(t *testing.T) {
			c := novoCenario(t)
			c.fixa("08:00")
			autor := c.Responsavel
			if papel == "cuidadora" {
				autor = c.Cuidadoras[0]
			}
			parada := c.desfazer(autor, em(0, 7, 55), em(0, 8, 5))
			c.passo(em(0, 8, 5))
			c.passo(em(0, 8, 19))
			c.conferirNenhum()
			c.passo(em(0, 8, 20))
			c.conferir(push.TipoConferirParada, c.equipe()...)
			c.passo(em(0, 8, 21))
			c.passo(em(0, 8, 50))
			c.conferir(push.TipoConferirParada, c.equipe()...)
			c.conferirChave(parada)
			c.conferirDose(0, 0, 0)
		})
	}
}

func TestConferirParadaComHorarioAvisado(t *testing.T) { // RF-59
	c := novoCenario(t)
	c.fixa("08:00")
	parada := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	c.trocarDeRemedio()
	c.fixa("08:00")
	c.passo(em(0, 8, 15))
	c.conferirDose(0, 1, 0) // a do outro remédio
	c.conferir(push.TipoConferirParada)
	c.passo(em(0, 8, 20))
	c.conferir(push.TipoConferirParada, c.equipe()...)
	c.conferirChave(parada)
	c.passo(em(0, 8, 30))
	c.conferirDose(0, 1, 1)
}

func TestConferirParadaUmaPorParada(t *testing.T) { // RF-59
	for _, comRegistro := range []bool{false, true} {
		nome := "nenhuma registrada"
		if comRegistro {
			nome = "uma registrada" // as outras duas ainda pedem conferência
		}
		t.Run(nome, func(t *testing.T) {
			c := novoCenario(t)
			p := c.fixa("08:00", "09:00", "10:00")
			parada := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 10, 5))
			if comRegistro {
				c.relatar(p, em(0, 8, 0), em(0, 10, 10), "dada")
			}
			c.passo(em(0, 10, 19))
			c.conferir(push.TipoConferirParada)
			c.passo(em(0, 10, 20))
			c.passo(em(0, 10, 21))
			c.conferir(push.TipoConferirParada, c.equipe()...)
			c.conferirChave(parada)
			c.conferirDose(0, 0, 0)
		})
	}
}

// RF-59: a chave é o id da parada. Com o horário na chave, a segunda parada se perderia.
func TestConferirParadaDuasNaMesmaHora(t *testing.T) {
	c := novoCenario(t)
	c.fixa("08:00")
	primeira := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	c.trocarDeRemedio()
	c.fixa("08:00")
	segunda := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	c.passo(em(0, 8, 20))
	c.passo(em(0, 8, 21))
	c.conferir(push.TipoConferirParada, slices.Repeat(c.equipe(), 2)...)
	c.conferirChave(primeira)
	c.conferirChave(segunda)
}

// RF-59: a segunda parada não tem dose no intervalo dela, e não repete o aviso da primeira.
func TestConferirParadaDuasDoMesmoRemedio(t *testing.T) {
	c := novoCenario(t)
	c.fixa("08:00")
	primeira := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	c.desfazer(c.Responsavel, em(0, 8, 10), em(0, 8, 12))
	for _, minuto := range []int{20, 27, 28} {
		c.passo(em(0, 8, minuto))
	}
	c.conferir(push.TipoConferirParada, c.equipe()...)
	c.conferirChave(primeira)
}

func TestConferirParadaRegistrada(t *testing.T) { // RF-59: recusa e dose não dada contam como registro
	for _, resultado := range []string{"dada", "recusada", "nao_dada"} {
		t.Run(resultado, func(t *testing.T) {
			c := novoCenario(t)
			p := c.fixa("08:00")
			c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
			c.relatar(p, em(0, 8, 0), em(0, 8, 19), resultado)
			for _, minuto := range []int{19, 20, 35, 59} {
				c.passo(em(0, 8, minuto))
			}
			c.conferirNenhum()
		})
	}
}

func TestConferirParadaSemDose(t *testing.T) { // RF-59: nenhuma dose caiu no intervalo
	c := novoCenario(t)
	c.fixa("07:00")
	c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	c.passo(em(0, 8, 20))
	c.conferir(push.TipoConferirParada)
	c.conferirDose(0, 1, 1) // a das 7h venceu antes da parada
}

func TestConferirParadaParadoDeNovo(t *testing.T) { // RF-40 e RF-59: a dose saiu da lista
	c := novoCenario(t)
	c.fixa("08:00")
	c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	c.parar(em(0, 8, 10))
	c.passo(em(0, 8, 20))
	c.passo(em(0, 8, 40))
	c.conferirNenhum()
}

func TestConferirParadaVirada(t *testing.T) { // RF-60
	manaus, err := time.LoadLocation("America/Manaus")
	if err != nil {
		t.Fatal(err)
	}
	// Cada hora é a do fuso do paciente, no dia 2026-03-02+dia.
	type hora struct{ dia, hora, minuto int }
	casos := []struct {
		nome                 string
		fuso                 *time.Location
		dose                 string
		parou, voltou, aviso hora
	}{
		{"desfazer e aviso no dia seguinte", saoPaulo, "23:50", hora{0, 23, 45}, hora{1, 0, 5}, hora{1, 0, 20}},
		{"em outro fuso", manaus, "23:50", hora{0, 23, 45}, hora{1, 0, 5}, hora{1, 0, 20}},
		{"só o aviso no dia seguinte", saoPaulo, "23:50", hora{0, 23, 45}, hora{0, 23, 55}, hora{1, 0, 10}},
		{"dose na véspera do desfazer", saoPaulo, "20:00", hora{0, 19, 55}, hora{1, 10, 0}, hora{1, 10, 15}},
		// A dose tem mais de 24 horas no aviso. O alcance conta da volta.
		{"três dias", saoPaulo, "23:55", hora{0, 23, 50}, hora{1, 23, 48}, hora{2, 0, 3}},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			c := novoCenario(t)
			c.executar(`UPDATE pacientes SET fuso = $2 WHERE id = $1`, c.Paciente, caso.fuso.String())
			quando := func(h hora) time.Time {
				return time.Date(2026, time.March, 2+h.dia, h.hora, h.minuto, 0, 0, caso.fuso)
			}
			c.fixa(caso.dose)
			parada := c.desfazer(c.Responsavel, quando(caso.parou), quando(caso.voltou))
			aviso := quando(caso.aviso)
			c.passo(aviso.Add(-time.Minute))
			c.conferir(push.TipoConferirParada)
			c.passo(aviso)
			c.passo(aviso.Add(time.Minute))
			c.conferir(push.TipoConferirParada, c.equipe()...)
			c.conferirChave(parada)
			c.conferir(push.TipoDoseAtrasada)
			c.conferir(push.TipoDoseSemRegistro)
		})
	}
}

// RF-59 com o servidor que ficou parado: o aviso ainda sai até 24 horas depois da volta.
func TestConferirParadaLimiteDe24Horas(t *testing.T) {
	for _, caso := range []struct {
		nome   string
		minuto int
		sai    bool
	}{{"um minuto antes", 4, true}, {"na hora exata", 5, true}, {"um minuto depois", 6, false}} {
		t.Run(caso.nome, func(t *testing.T) {
			c := novoCenario(t)
			c.fixa("08:00")
			c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
			c.passo(em(1, 8, caso.minuto))
			var esperados []uuid.UUID
			if caso.sai {
				esperados = c.equipe()
			}
			c.conferir(push.TipoConferirParada, esperados...)
		})
	}
}

func TestDesfeitaSemAvisoComum(t *testing.T) { // RF-45
	t.Run("a vencida antes da parada avisa", func(t *testing.T) {
		c := novoCenario(t)
		c.fixa("06:00", "08:00")
		c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
		for _, minuto := range []int{5, 14, 15, 20, 30, 59} {
			c.passo(em(0, 8, minuto))
		}
		c.conferirDose(0, 1, 1) // só a das 6h
		c.conferir(push.TipoConferirParada, c.equipe()...)
	})
	t.Run("limites do intervalo", func(t *testing.T) { // a hora da parada está dentro, e a da volta, fora
		c := novoCenario(t)
		c.fixa("08:00", "09:00")
		c.desfazer(c.Responsavel, em(0, 8, 0), em(0, 9, 0))
		c.passo(em(0, 9, 0))
		c.passo(em(0, 9, 14))
		c.conferirDose(1, 0, 0)
		c.conferir(push.TipoConferirParada)
		c.passo(em(0, 9, 15))
		c.conferirDose(1, 1, 0)
		c.conferir(push.TipoConferirParada, c.equipe()...)
		c.passo(em(0, 9, 30))
		c.conferirDose(1, 1, 1)
	})
}

// A dose das 12h foi dada às 9h50, o remédio parou às 10h e voltou às 11h com dose nova.
// As duas doses novas pedem conferência pela dose adiantada, e isso não cala aviso nenhum.
func TestRF66AvisosComuns(t *testing.T) {
	c := novoCenario(t)
	antiga := c.fixa("12:00")
	c.relatar(antiga, em(0, 12, 0), em(0, 9, 50), "dada")
	c.voltarComDoseNova(em(0, 10, 0), em(0, 11, 0))
	nova := c.fixaDesde(em(0, 11, 0), "12:00", "20:00")
	c.conferirMotivo(nova, em(0, 12, 0), em(0, 11, 1), dose.PorMudanca)
	c.conferirMotivo(nova, em(0, 20, 0), em(0, 11, 1), dose.PorMudanca)

	for _, p := range []struct {
		hora, minuto                    int
		lembretes, atrasos, semRegistro int
	}{
		{11, 59, 0, 0, 0},
		{12, 0, 1, 0, 0},
		{12, 14, 1, 0, 0},
		{12, 15, 1, 1, 0},
		{12, 29, 1, 1, 0},
		{12, 30, 1, 1, 1},
		{12, 31, 1, 1, 1},
		{19, 59, 1, 1, 1},
		{20, 0, 2, 1, 1},
		{20, 14, 2, 1, 1},
		{20, 15, 2, 2, 1},
		{20, 29, 2, 2, 1},
		{20, 30, 2, 2, 2},
		{20, 31, 2, 2, 2},
	} {
		c.passo(em(0, p.hora, p.minuto))
		c.conferirDose(p.lembretes, p.atrasos, p.semRegistro)
		c.conferir(push.TipoConferirParada)
		if t.Failed() {
			t.Fatalf("falhou no passo das %dh%02d", p.hora, p.minuto)
		}
	}
}

// Depois do `conferir_parada`, cada anulação devolve a dose ao aviso de atraso comum.
func TestRF67AnuladaDepoisDoPush(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa("08:00")
	parada := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	conferir := func(quando string, anulacoes int) {
		t.Helper()
		c.conferirDose(0, anulacoes, anulacoes)
		c.conferir(push.TipoConferirParada, c.equipe()...)
		c.conferirChave(parada)
		if t.Failed() {
			t.Fatalf("falhou %s", quando)
		}
	}
	c.passo(em(0, 8, 20))
	conferir("depois do push", 0)

	primeiro := c.relatar(p, em(0, 8, 0), em(0, 8, 25), "dada")
	c.passo(em(0, 8, 35))
	conferir("com o primeiro registro", 0)
	c.anular(primeiro, em(0, 8, 40))
	c.conferirMotivo(p, em(0, 8, 0), em(0, 8, 40), dose.PorParada)
	c.passo(em(0, 8, 40))
	conferir("na primeira anulação", 1)
	c.passo(em(0, 8, 41))
	conferir("ao repetir o passo", 1)

	segundo := c.relatar(p, em(0, 8, 0), em(0, 8, 50), "dada")
	c.passo(em(0, 8, 52))
	conferir("com o segundo registro", 1)
	c.anular(segundo, em(0, 8, 55))
	c.passo(em(0, 8, 55))
	conferir("na segunda anulação", 2)
	c.passo(em(0, 8, 56))
	conferir("ao repetir o passo da segunda", 2)
}

func TestAnuladaAntesDoPush(t *testing.T) { // RF-45 e RF-67: vale o aviso comum, e não o conferir_parada
	c := novoCenario(t)
	p := c.fixa("08:00")
	c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	c.anular(c.relatar(p, em(0, 8, 0), em(0, 8, 8), "dada"), em(0, 8, 12))
	c.passo(em(0, 8, 13))
	c.conferirDose(1, 0, 0)
	c.passo(em(0, 8, 15))
	c.conferirDose(1, 1, 0)
	c.passo(em(0, 8, 20))
	c.passo(em(0, 8, 30))
	c.passo(em(0, 8, 31))
	c.conferirDose(1, 1, 1)
	c.conferir(push.TipoConferirParada)
}

// RF-59 e RF-67: a dose anulada vai para o aviso comum, e a sem relato mantém o da parada.
func TestAnuladaEOutraSemRelato(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa("08:00", "09:00")
	parada := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 9, 5))
	c.anular(c.relatar(p, em(0, 8, 0), em(0, 9, 8), "dada"), em(0, 9, 12))
	c.passo(em(0, 9, 20))
	c.passo(em(0, 9, 45))
	c.conferirDose(0, 1, 1) // só a das 8h
	c.conferir(push.TipoConferirParada, c.equipe()...)
	c.conferirChave(parada)
}

// RF-67: na dose da parada desfeita, o alcance conta da volta. A dose das 23h55 do dia 0
// tem mais de 24 horas quando alguém a anula, e ainda avisa.
func TestRF67AnuladaComMaisDe24Horas(t *testing.T) {
	cenarioLongo := func(t *testing.T, horarios ...string) (*cenario, uuid.UUID, uuid.UUID) {
		t.Helper()
		c := novoCenario(t)
		p := c.fixa(horarios...)
		parada := c.desfazer(c.Responsavel, em(0, 23, 50), em(1, 23, 48))
		return c, p, parada
	}
	// darAdoDia1 registra a dose comum do dia da volta, para ela não entrar na conta.
	darAdoDia1 := func(c *cenario, p uuid.UUID, minuto int) {
		c.t.Helper()
		c.relatar(p, em(1, 23, minuto), em(1, 23, 50), "dada")
	}
	das23h55 := em(0, 23, 55)

	t.Run("depois do push", func(t *testing.T) {
		c, p, parada := cenarioLongo(t, "23:55")
		darAdoDia1(c, p, 55)
		c.passo(em(2, 0, 3))
		c.conferir(push.TipoConferirParada, c.equipe()...)
		primeiro := c.relatar(p, das23h55, em(2, 0, 10), "dada")
		c.passo(em(2, 0, 11))
		c.conferirDose(0, 0, 0)
		c.anular(primeiro, em(2, 0, 20))
		c.passo(em(2, 0, 20))
		c.conferirDose(0, 1, 1)
		c.passo(em(2, 0, 21))
		c.conferirDose(0, 1, 1)

		segundo := c.relatar(p, das23h55, em(2, 0, 30), "dada")
		c.passo(em(2, 0, 31))
		c.conferirDose(0, 1, 1)
		c.anular(segundo, em(2, 0, 40))
		c.passo(em(2, 0, 40))
		c.passo(em(2, 0, 41))
		c.conferirDose(0, 2, 2)
		c.conferir(push.TipoConferirParada, c.equipe()...)
		c.conferirChave(parada)
	})
	t.Run("antes do push", func(t *testing.T) { // não espera os 15 minutos da volta
		c, p, _ := cenarioLongo(t, "23:55")
		darAdoDia1(c, p, 55)
		c.anular(c.relatar(p, das23h55, em(1, 23, 52), "dada"), em(1, 23, 56))
		c.passo(em(1, 23, 56))
		c.conferirDose(0, 1, 1)
		c.passo(em(2, 0, 3))
		c.passo(em(2, 0, 4))
		c.conferirDose(0, 1, 1)
		c.conferir(push.TipoConferirParada)
	})
	t.Run("com outra sem relato", func(t *testing.T) { // uma dose não esconde a outra
		c, p, parada := cenarioLongo(t, "23:52", "23:55")
		darAdoDia1(c, p, 52)
		darAdoDia1(c, p, 55)
		c.anular(c.relatar(p, das23h55, em(2, 0, 0), "dada"), em(2, 0, 2))
		c.passo(em(2, 0, 3))
		c.passo(em(2, 0, 4))
		c.conferirDose(0, 1, 1)
		c.conferir(push.TipoConferirParada, c.equipe()...)
		c.conferirChave(parada)
	})
	for _, caso := range []struct {
		nome          string
		minuto, vezes int
	}{{"24 horas depois da volta", 48, 1}, {"um minuto além", 49, 0}} {
		t.Run(caso.nome, func(t *testing.T) {
			c, p, _ := cenarioLongo(t, "23:55")
			darAdoDia1(c, p, 55)
			c.anular(c.relatar(p, das23h55, em(2, 0, 10), "dada"), em(2, 23, 47))
			c.passo(em(2, 23, caso.minuto))
			c.conferirDose(0, caso.vezes, caso.vezes)
			c.conferir(push.TipoConferirParada)
		})
	}
}

func TestFalhaDeDosesNaoImpedeParadas(t *testing.T) {
	c := novoCenario(t)
	c.fixa("08:00")
	parada := c.desfazer(c.Responsavel, em(0, 7, 55), em(0, 8, 5))
	if nome := c.ag.urgentes[0].nome; nome != "doses" {
		t.Fatalf("a primeira rotina urgente é %q, esperado doses", nome)
	}
	c.ag.urgentes[0].executar = func(context.Context, pgx.Tx, paciente, time.Time) error { panic("falha de teste") }
	c.agora = em(0, 8, 20)
	if err := c.ag.Passo(t.Context()); !errors.Is(err, errPanico) {
		t.Errorf("erro = %v, esperado %v", err, errPanico)
	}
	c.conferir(push.TipoConferirParada, c.equipe()...)
	c.conferirChave(parada)
}
