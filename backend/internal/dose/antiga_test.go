package dose

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/push"
)

// comecarAgora grava o que a troca com `comecar_agora` grava, com a nova já no banco.
func (c cenario) comecarAgora(t *testing.T, antiga, nova uuid.UUID, quando time.Time) {
	t.Helper()
	c.encerrar(t, antiga, quando)
	c.executar(t, `UPDATE prescricoes SET substituida_por = $2 WHERE id = $1`, antiga, nova)
}

// trocaComum grava o que a troca comum grava no dia n: a antiga vale até o fim dele.
func (c cenario) trocaComum(t *testing.T, antiga, nova uuid.UUID, n int) {
	t.Helper()
	c.executar(t, `UPDATE prescricoes SET fim = $2, substituida_por = $3 WHERE id = $1`, antiga, data(n), nova)
}

// cenarioTrocado tem a troca às 8h30 do dia zero, com `comecar_agora`, e a cuidadora 2 de plantão.
func cenarioTrocado(t *testing.T) (c cenario, antiga, nova uuid.UUID) {
	t.Helper()
	c = novoCenario(t)
	c.executar(t, `UPDATE remedios SET via = 'oral' WHERE id = $1`, c.remedio)
	c.plantao(t, 2)
	antiga = c.fixa(t, -3, nil, "08:00", "20:00")
	nova = c.fixa(t, 0, []string{"09:00", "21:00"}, "09:00", "21:00")
	c.comecarAgora(t, antiga, nova, em(0, 8, 30))
	return c, antiga, nova
}

func doseEm(prescricao uuid.UUID, prevista, ocorrido time.Time) Entrada {
	e := envio(prescricao, Dada, ocorrido)
	e.PrevistaPara = &prevista
	return e
}

func (c cenario) registrarEm(t *testing.T, m acesso.Membro, e Entrada, agora time.Time) {
	t.Helper()
	if r, err := Registrar(t.Context(), c.pool, m, e, agora); err != nil || !r.Novo {
		t.Fatalf("resultado = %+v, erro %v", r, err)
	}
}

func (c cenario) recusarEm(t *testing.T, e Entrada, agora time.Time, detalhe string) {
	t.Helper()
	antes := c.contar(t)
	_, err := Registrar(t.Context(), c.pool, c.cuidadora(0), e, agora)
	if err == nil {
		t.Fatal("aceitou o envio")
	}
	conferirFalha(t, err, 422, "entrada_invalida", detalhe)
	c.conferirTotais(t, antes)
}

// exigirConferencia compara quem recebe o aviso de conferir antes deste relato.
func (c cenario) exigirConferencia(t *testing.T, registro uuid.UUID, esperados ...uuid.UUID) {
	t.Helper()
	c.exigirAviso(t, push.TipoConferirAntes, registro, esperados...)
}

// RF-32
func TestAntigaPelaFila(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	e := pelaFila(envio(antiga, Dada, em(0, 8, 5)))
	c.registrar(t, c.cuidadora(0), e)
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
	c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
	// RF-07: a repetição não baixa nem avisa de novo.
	if r := c.registrar(t, c.cuidadora(0), e); r.Novo {
		t.Errorf("repetição = %+v", r)
	}
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
	c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
}

// O aviso não depende do relógio de quem chamou, lido antes da espera pela trava.
func TestAntigaComRelogioAnterior(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	e := pelaFila(envio(antiga, Dada, em(0, 8, 5)))
	c.registrarEm(t, c.cuidadora(0), e, em(0, 8, 29))
	c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
}

func TestPendentesMarcadas(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	c.conferir(t, 0, em(0, 12, 0), "09:00=atrasada", "21:00=pendente")
	c.registrar(t, c.cuidadora(0), pelaFila(envio(antiga, Dada, em(0, 8, 5))))
	c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "09:00=conferir_antes", "21:00=conferir_antes")
	c.conferir(t, 1, em(0, 12, 0), "09:00=pendente", "21:00=pendente")
}

func TestNaHoraSemConfirmar(t *testing.T) {
	c, antiga, nova := cenarioTrocado(t)
	c.registrar(t, c.cuidadora(0), pelaFila(envio(antiga, Dada, em(0, 8, 5))))
	e := doseEm(nova, em(0, 9, 0), em(0, 11, 0))
	c.recusar(t, c.cuidadora(1), e, 409, "conferir_antes", "")
	c.recusar(t, c.membro(), e, 409, "conferir_antes", "")
	// Quem não deu a dose não tem o que conferir.
	recusa := doseEm(nova, em(0, 9, 0), em(0, 11, 0))
	recusa.Resultado, recusa.Motivo = Recusada, "Enjoo"
	c.registrar(t, c.cuidadora(1), recusa)
	c.exigirConferencia(t, recusa.ID)
	// A dose recusada ainda aceita dose dada, e pede a mesma conferência.
	c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "09:00=recusada", "21:00=conferir_antes")
	c.recusar(t, c.cuidadora(1), e, 409, "conferir_antes", "")
	e.Confirmacoes = []string{ConferirAntes}
	c.registrar(t, c.cuidadora(1), e)
	c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "09:00=dada", "21:00=conferir_antes")
}

func TestNaHoraConfirmada(t *testing.T) {
	c, antiga, nova := cenarioTrocado(t)
	c.registrar(t, c.cuidadora(0), pelaFila(envio(antiga, Dada, em(0, 8, 5))))
	e := doseEm(nova, em(0, 9, 0), em(0, 11, 0))
	e.Confirmacoes = []string{ConferirAntes}
	c.registrar(t, c.cuidadora(1), e)
	c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "09:00=dada", "21:00=conferir_antes")
	c.conferirTotais(t, totais{registros: 2, baixas: 2, saldo: "-1"})
	c.exigirConferencia(t, e.ID) // a pessoa conferiu
}

// A pessoa já deu a dose: recusar perderia o relato.
func TestPendenteMarcadaPelaFila(t *testing.T) {
	c, antiga, nova := cenarioTrocado(t)
	c.registrar(t, c.cuidadora(0), pelaFila(envio(antiga, Dada, em(0, 8, 5))))
	e := pelaFila(doseEm(nova, em(0, 9, 0), em(0, 9, 0)))
	c.registrar(t, c.cuidadora(1), e)
	c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "09:00=dada", "21:00=conferir_antes")
	c.conferirTotais(t, totais{registros: 2, baixas: 2, saldo: "-1"})
	c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
}

func TestAnuladaLimpa(t *testing.T) {
	c, antiga, nova := cenarioTrocado(t)
	e := pelaFila(envio(antiga, Dada, em(0, 8, 5)))
	c.registrar(t, c.cuidadora(0), e)
	c.anular(t, e.ID)
	c.conferir(t, 0, em(0, 8, 45), "09:00=pendente", "21:00=pendente")
	c.registrar(t, c.cuidadora(1), doseEm(nova, em(0, 9, 0), em(0, 9, 0)))
}

func TestAntigaRecusadaPelaFila(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	e := pelaFila(envio(antiga, Recusada, em(0, 8, 5)))
	c.registrar(t, c.cuidadora(0), e)
	c.conferir(t, 0, em(0, 12, 0), "08:00=recusada", "09:00=atrasada", "21:00=pendente")
	c.exigirConferencia(t, e.ID)
}

// Dois relatos da mesma dose antiga: uma baixa, um conflito, e um aviso por relato.
func TestAntigaEmConflito(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	primeira, segunda := pelaFila(envio(antiga, Dada, em(0, 8, 5))), pelaFila(envio(antiga, Dada, em(0, 8, 10)))
	c.registrar(t, c.cuidadora(0), primeira)
	c.registrar(t, c.cuidadora(1), segunda)
	c.exigirConflito(t, segunda.ID, primeira.ID)
	c.conferirTotais(t, totais{registros: 2, conflitos: 1, baixas: 1, avisos: 2, saldo: "-0.5"})
	c.exigirConferencia(t, segunda.ID, c.Responsavel, c.Cuidadoras[2])
	c.anular(t, primeira.ID)
	c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "09:00=conferir_antes", "21:00=conferir_antes")
}

// O celular segue sem rede no dia seguinte à troca com `comecar_agora`.
func TestComecarAgoraNoDiaSeguinte(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	e := doseEm(antiga, em(1, 8, 0), em(1, 8, 0))
	c.recusarEm(t, e, em(1, 12, 0), "prescricao_id") // na hora, a tela já mostra a nova
	c.registrarEm(t, c.cuidadora(0), pelaFila(e), em(1, 12, 0))
	c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
	c.conferir(t, 1, em(1, 8, 30), "08:00=dada", "09:00=conferir_antes", "21:00=conferir_antes")
	c.conferir(t, 0, em(0, 8, 45), "09:00=pendente", "21:00=pendente")
	c.conferir(t, 2, em(1, 8, 30), "09:00=pendente", "21:00=pendente")
}

// A dose da véspera da troca continua na lista daquele dia, então aceita registro na hora.
func TestVesperaDaTrocaNaHora(t *testing.T) {
	for _, resultado := range []string{Dada, Recusada, NaoDada} {
		t.Run(resultado, func(t *testing.T) {
			c, antiga, _ := cenarioTrocado(t)
			c.conferir(t, -1, em(0, 10, 0), "08:00=atrasada", "20:00=atrasada")
			e := envio(antiga, resultado, em(-1, 20, 10))
			prevista := em(-1, 20, 0)
			e.PrevistaPara = &prevista
			c.registrarEm(t, c.cuidadora(0), e, em(0, 10, 0))
			c.conferir(t, -1, em(0, 10, 0), "08:00=atrasada", "20:00="+resultado)
			c.conferir(t, 0, em(0, 8, 45), "09:00=pendente", "21:00=pendente")
		})
	}
}

// Dada já no dia da troca, ela põe em conferência as doses que faltam nesse dia.
func TestVesperaDaTrocaDadaHoje(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	e := doseEm(antiga, em(-1, 20, 0), em(0, 7, 50))
	c.registrarEm(t, c.cuidadora(0), e, em(0, 8, 45))
	c.conferir(t, 0, em(0, 8, 45), "09:00=conferir_antes", "21:00=conferir_antes")
}

// No dia da troca a tela já mostra a nova, e a antiga segue recusada na hora.
func TestDiaDaTrocaNaHora(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	c.recusarEm(t, doseEm(antiga, em(0, 8, 0), em(0, 8, 5)), em(0, 10, 0), "prescricao_id")
}

func TestTrocaComumPelaFila(t *testing.T) {
	c, antiga := cenarioOral(t)
	c.plantao(t, 2)
	nova := c.fixa(t, 1, nil, "09:00", "21:00")
	c.trocaComum(t, antiga, nova, 0)

	// O dia da troca ainda é da antiga, na hora e pela fila.
	c.registrar(t, c.cuidadora(0), envio(antiga, Dada, em(0, 8, 0)))
	noite := pelaFila(doseEm(antiga, em(0, 20, 0), em(1, 0, 10)))
	c.registrarEm(t, c.cuidadora(0), noite, em(1, 7, 0))
	c.exigirConferencia(t, noite.ID)
	c.conferir(t, 1, em(1, 8, 30), "09:00=pendente", "21:00=pendente")

	e := doseEm(antiga, em(1, 8, 0), em(1, 8, 0))
	c.recusarEm(t, e, em(1, 12, 0), "prevista_para")
	c.registrarEm(t, c.cuidadora(0), pelaFila(e), em(1, 12, 0))
	c.conferirTotais(t, totais{registros: 3, baixas: 3, saldo: "-1.5"})
	c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
	c.conferir(t, 1, em(1, 8, 30), "08:00=dada", "09:00=conferir_antes", "21:00=conferir_antes")
	c.conferir(t, 2, em(1, 8, 30), "09:00=pendente", "21:00=pendente")

	// Horário que a antiga nunca previu segue recusado.
	c.recusarEm(t, pelaFila(doseEm(antiga, em(1, 8, 1), em(1, 8, 1))), em(1, 12, 0), "prevista_para")
}

// A dose adiantada do dia seguinte marca o dia dela, e não o último dia da antiga.
func TestAntigaAdiantada(t *testing.T) {
	c, antiga := cenarioOral(t)
	c.trocaComum(t, antiga, c.fixa(t, 1, nil, "09:00"), 0)
	e := pelaFila(doseEm(antiga, em(1, 8, 0), em(0, 21, 0)))
	c.registrarEm(t, c.cuidadora(0), e, em(1, 7, 0))
	c.exigirConferencia(t, e.ID, c.Responsavel)
	c.conferir(t, 0, em(0, 7, 0), "08:00=pendente", "20:00=pendente")
	c.conferir(t, 1, em(1, 7, 0), "08:00=dada", "09:00=conferir_antes")
}

// A dose de amanhã, dada e gravada antes da troca, também conta: a nova prevê a dela.
func TestAdiantadaAntesDaTroca(t *testing.T) {
	for _, agora := range []bool{true, false} {
		c, _ := cenarioOral(t)
		c.executar(t, `DELETE FROM prescricoes`)
		antiga := c.fixa(t, -3, nil, "00:05")
		c.relatar(t, relato{prescricao: antiga, prevista: em(1, 0, 5), ocorrido: em(0, 23, 50)})
		if agora {
			c.comecarAgora(t, antiga, c.fixa(t, 0, []string{}, "00:30"), em(0, 23, 55))
		} else {
			c.trocaComum(t, antiga, c.fixa(t, 1, nil, "00:30"), 0)
		}
		c.conferir(t, 1, em(1, 0, 0), "00:05=dada", "00:30=conferir_antes")
	}
}

func TestSeNecessarioPelaFila(t *testing.T) {
	t.Run("comecar agora", func(t *testing.T) {
		c, antiga := cenarioAvulso(t)
		c.plantao(t, 2)
		c.comecarAgora(t, antiga, c.fixa(t, 0, nil, "20:00"), em(0, 8, 30))
		e := avulsa(antiga, em(0, 10, 0))
		c.recusar(t, c.cuidadora(0), e, 422, "entrada_invalida", "prescricao_id")
		c.registrar(t, c.cuidadora(0), pelaFila(e))
		c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-2"})
		c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
		c.conferir(t, 0, em(0, 12, 0), "20:00=conferir_antes")
		c.conferir(t, 1, em(0, 12, 0), "20:00=pendente")
	})
	t.Run("troca comum", func(t *testing.T) {
		c, antiga := cenarioAvulso(t)
		c.plantao(t, 2)
		c.trocaComum(t, antiga, c.fixa(t, 1, nil, "20:00"), 0)
		ultima := pelaFila(avulsa(antiga, em(0, 23, 0)))
		c.registrarEm(t, c.cuidadora(0), ultima, em(1, 12, 0))
		c.exigirConferencia(t, ultima.ID)
		c.conferir(t, 1, em(1, 12, 0), "20:00=pendente")

		e := avulsa(antiga, em(1, 10, 0))
		c.recusarEm(t, e, em(1, 12, 0), "ocorrido_em")
		c.registrarEm(t, c.cuidadora(0), pelaFila(e), em(1, 12, 0))
		c.conferirTotais(t, totais{registros: 2, baixas: 2, saldo: "-4"})
		c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
		c.conferir(t, 1, em(1, 12, 0), "20:00=conferir_antes")
		c.conferir(t, 2, em(1, 12, 0), "20:00=pendente")
	})
}

func TestTerminadaSemOutra(t *testing.T) {
	c, fixa := cenarioOral(t)
	avulso := c.seNecessario(t, 0)
	c.executar(t, `UPDATE prescricoes SET fim = $1`, data(0))
	c.recusarEm(t, pelaFila(doseEm(fixa, em(1, 8, 0), em(1, 8, 0))), em(1, 12, 0), "prevista_para")
	c.recusarEm(t, pelaFila(avulsa(avulso, em(1, 8, 0))), em(1, 12, 0), "ocorrido_em")
	c.executar(t, `UPDATE prescricoes SET fim = NULL, encerrada_em = $1`, em(0, 8, 30))
	c.recusarEm(t, pelaFila(doseEm(fixa, em(0, 8, 0), em(0, 8, 0))), em(0, 12, 0), "prescricao_id")
	c.recusarEm(t, pelaFila(avulsa(avulso, em(0, 10, 0))), em(0, 12, 0), "prescricao_id")
}

// A dose da véspera, que chega depois da troca, é de quando a antiga valia.
func TestDiaSeguinte(t *testing.T) {
	c, antiga, _ := cenarioTrocado(t)
	e := pelaFila(doseEm(antiga, em(-1, 20, 0), em(-1, 20, 0)))
	c.registrar(t, c.cuidadora(0), e)
	c.conferir(t, 0, em(0, 8, 45), "09:00=pendente", "21:00=pendente")
	c.conferir(t, -1, em(0, 8, 45), "08:00=atrasada", "20:00=dada")
	c.exigirConferencia(t, e.ID)
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
}

// A troca não estende a prescrição que já tinha data para acabar.
func TestFilaRespeitaFimInformado(t *testing.T) {
	c := novoCenario(t)
	c.executar(t, `UPDATE remedios SET via = 'oral' WHERE id = $1`, c.remedio)
	antiga, nova := c.fixa(t, -5, nil, "08:00"), c.fixa(t, 1, nil, "08:00")
	c.trocaComum(t, antiga, nova, -1)
	c.executar(t, `UPDATE prescricoes SET fim_previsto = $2 WHERE id = $1`, antiga, data(-1))
	c.recusarEm(t, pelaFila(envio(antiga, Dada, em(0, 8, 5))), em(0, 12, 0), "prevista_para")
	c.executar(t, `UPDATE prescricoes SET fim_previsto = $2 WHERE id = $1`, antiga, data(0))
	c.registrar(t, c.cuidadora(0), pelaFila(envio(antiga, Dada, em(0, 8, 5))))
}
