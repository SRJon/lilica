package aceite

import (
	"context"
	"maps"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// toda devolve a equipe inteira: o responsável e as três cuidadoras.
func (a *ambiente) toda() []uuid.UUID {
	return append([]uuid.UUID{a.f.Responsavel}, a.f.Cuidadoras[:]...)
}

// exigirAvisos compara a fila com o esperado: cada pessoa com `vezes` avisos do tipo, e mais
// ninguém. Sem pessoas, o tipo não pode ter nenhum aviso.
func (a *ambiente) exigirAvisos(quando, tipo string, vezes int, pessoas ...uuid.UUID) {
	a.t.Helper()
	linhas, err := a.pool.Query(context.Background(),
		`SELECT destinatario_id FROM notificacoes WHERE paciente_id = $1 AND tipo = $2`, a.f.Paciente, tipo)
	if err != nil {
		a.t.Fatal(err)
	}
	ids, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		a.t.Fatal(err)
	}
	obtido, quer := map[uuid.UUID]int{}, map[uuid.UUID]int{}
	for _, id := range ids {
		obtido[id]++
	}
	for _, id := range pessoas {
		quer[id] = vezes
	}
	if !maps.Equal(obtido, quer) {
		a.t.Errorf("%s: %s = %d avisos para %d pessoas, quer %d para cada uma de %d pessoas",
			quando, tipo, len(ids), len(obtido), vezes, len(pessoas))
	}
}

// prescreverEm grava a prescrição que nasceu em `criada`, com todos os horários valendo já no
// primeiro dia. É o que a rota grava quando nenhum horário passou. O teste usa a hora do caso, e
// não a da rota, que é a de verdade.
func (a *ambiente) prescreverEm(remedio uuid.UUID, criada time.Time, horarios ...string) uuid.UUID {
	a.t.Helper()
	id := uuid.New()
	a.exec(`INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, horarios_primeiro_dia,
			inicio, autor_id, criada_em)
		VALUES ($1, $2, $3, $1, 'fixa', 1, $4, $4, $5::date, $6, $7)`,
		id, a.f.Paciente, remedio, horarios, a.dia(criada), a.f.Responsavel, criada)
	return id
}

// relatarEm grava uma dose dada com a hora do fato e a de gravação iguais. Pela rota, a hora de
// gravação seria a do banco, posterior à parada do caso, e a dose pareceria vinda da fila.
func (a *ambiente) relatarEm(remedio, prescricao uuid.UUID, prevista, gravado time.Time) {
	a.t.Helper()
	a.exec(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, gravado_em, dia, remedio_id, prescricao_id,
			prevista_para, resultado, quantidade)
		VALUES ($1, $2, 'dose', $3, $4, $4, $5::date, $6, $7, $8, 'dada', 1)`,
		uuid.New(), a.f.Paciente, a.f.Cuidadoras[0], gravado, a.dia(gravado), remedio, prescricao, prevista)
}

// TestRF59ConferirParada: parada às 7h55, desfeita às 8h05, com a dose das 8h sem registro. Às
// 8h20 toda a equipe recebe `conferir_parada`, uma vez por parada.
func TestRF59ConferirParada(t *testing.T) {
	t.Run("outro remédio das 8h já avisado", func(t *testing.T) {
		a := novoAmbiente(t)
		outro := a.novoRemedio("Outro Remédio Fictício")
		a.prescreverEm(outro, a.no(0, 6, 0), "08:00")
		remedio := a.novoRemedio(nomeRemedio)
		// Três doses no intervalo da mesma parada dão um push só.
		a.prescreverEm(remedio, a.no(0, 6, 0), "07:58", "08:00", "08:04")
		a.voltarParada(a.gravarParada(remedio, a.no(0, 7, 55)), a.no(0, 8, 5), true)

		a.passar(a.no(0, 8, 19))
		if n := a.avisos("dose_atrasada"); n == 0 {
			t.Fatal("cenário: o outro remédio das 8h ainda não gerou aviso de atraso")
		}
		a.exigirAvisos("às 8h19", "conferir_parada", 0)
		a.passar(a.no(0, 8, 20))
		a.exigirAvisos("às 8h20", "conferir_parada", 1, a.toda()...)
		a.passar(a.no(0, 8, 21))
		a.passar(a.no(0, 9, 0))
		a.exigirAvisos("às 9h", "conferir_parada", 1, a.toda()...)
	})

	t.Run("duas paradas com dose no mesmo horário", func(t *testing.T) {
		a := novoAmbiente(t)
		for _, nome := range []string{nomeRemedio, "Outro Remédio Fictício"} {
			remedio := a.novoRemedio(nome)
			a.prescreverEm(remedio, a.no(0, 6, 0), "08:00")
			a.voltarParada(a.gravarParada(remedio, a.no(0, 7, 55)), a.no(0, 8, 5), true)
		}
		a.passar(a.no(0, 8, 20))
		a.exigirAvisos("às 8h20", "conferir_parada", 2, a.toda()...)
	})

	// O segundo remédio, sem registro, prova que o silêncio do primeiro vem do registro.
	t.Run("com registro antes das 8h20", func(t *testing.T) {
		a := novoAmbiente(t)
		for _, registrada := range []bool{true, false} {
			remedio := a.novoRemedio(nomeRemedio)
			prescricao := a.prescreverEm(remedio, a.no(0, 6, 0), "08:00")
			a.voltarParada(a.gravarParada(remedio, a.no(0, 7, 55)), a.no(0, 8, 5), true)
			if registrada {
				a.relatarEm(remedio, prescricao, a.no(0, 8, 0), a.no(0, 8, 10))
			}
		}
		a.passar(a.no(0, 8, 20))
		a.passar(a.no(0, 8, 40))
		a.exigirAvisos("uma registrada e outra não", "conferir_parada", 1, a.toda()...)
	})
}

// TestRF60ViradaDoDia: o push `conferir_parada` sai quando a dose, o desfazer e o aviso caem em
// dias diferentes.
func TestRF60ViradaDoDia(t *testing.T) {
	casos := []struct {
		nome, horario string
		diaDaParada   int
		parou         [2]int
		diaDaVolta    int
		voltou        [2]int
		antes, vence  [2]int
	}{
		// A dose de ontem às 23h50, o desfazer à 0h05 e o aviso à 0h20.
		{"dose ontem, desfazer e aviso hoje", "23:50", -1, [2]int{23, 45}, 0, [2]int{0, 5}, [2]int{0, 19}, [2]int{0, 20}},
		// A dose de anteontem às 23h58, o desfazer ontem às 23h50 e o aviso hoje à 0h05.
		{"cada um em um dia", "23:58", -2, [2]int{23, 55}, -1, [2]int{23, 50}, [2]int{0, 4}, [2]int{0, 5}},
	}
	for _, c := range casos {
		t.Run(c.nome, func(t *testing.T) {
			a := novoAmbiente(t)
			remedio := a.novoRemedio(nomeRemedio)
			a.prescrever(remedio, c.horario)
			parada := a.gravarParada(remedio, a.no(c.diaDaParada, c.parou[0], c.parou[1]))
			a.voltarParada(parada, a.no(c.diaDaVolta, c.voltou[0], c.voltou[1]), true)

			a.passar(a.no(0, c.antes[0], c.antes[1]))
			a.exigirAvisos("um minuto antes", "conferir_parada", 0)
			a.passar(a.no(0, c.vence[0], c.vence[1]))
			a.exigirAvisos("15 minutos depois da volta", "conferir_parada", 1, a.toda()...)
			a.passar(a.no(0, 1, 0))
			a.exigirAvisos("à 1h", "conferir_parada", 1, a.toda()...)
		})
	}
}

// TestRF66DoseAdiantada: a dose das 12h dada às 9h50, a parada às 10h e a volta às 11h com 12h e
// 20h. A nova das 12h pede conferência, e as duas novas recebem lembrete e atraso comuns.
func TestRF66DoseAdiantada(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	antiga := a.prescreverEm(remedio, a.no(0, 6, 0), "12:00")
	a.relatarEm(remedio, antiga, a.no(0, 12, 0), a.no(0, 9, 50))
	a.voltarParada(a.gravarParada(remedio, a.no(0, 10, 0)), a.no(0, 11, 0), false)
	nova := a.prescreverEm(remedio, a.no(0, 11, 0), "12:00", "20:00")

	var das12 objeto
	for _, d := range a.doses(a.resp, a.hoje()) {
		if d["prescricao_id"] == nova.String() && d["prevista_para"] == instante(a.no(0, 12, 0)) {
			das12 = d
		}
	}
	if das12["situacao"] != "conferir_antes" {
		t.Errorf("a nova das 12h está em %v, quer conferir_antes", das12["situacao"])
	}
	if das12["conferir_por"] != "mudanca" {
		t.Errorf("a nova das 12h tem conferir_por = %v, quer mudanca", das12["conferir_por"])
	}

	cuidadoras, responsavel := a.f.Cuidadoras[:], a.f.Responsavel
	passos := []struct {
		quando                         string
		em                             time.Time
		lembretes, atrasos, semRelatos int
	}{
		{"às 12h", a.no(0, 12, 0), 1, 0, 0},
		{"às 12h15", a.no(0, 12, 15), 1, 1, 0},
		{"às 12h30", a.no(0, 12, 30), 1, 1, 1},
		{"às 20h", a.no(0, 20, 0), 2, 1, 1},
		{"às 20h15", a.no(0, 20, 15), 2, 2, 1},
		{"às 20h30", a.no(0, 20, 30), 2, 2, 2},
	}
	for _, p := range passos {
		a.passar(p.em)
		a.exigirVezes(p.quando, "lembrete_dose", p.lembretes, cuidadoras...)
		a.exigirVezes(p.quando, "dose_atrasada", p.atrasos, cuidadoras...)
		a.exigirVezes(p.quando, "dose_sem_registro", p.semRelatos, responsavel)
	}
	a.exigirAvisos("no fim do dia", "conferir_parada", 0)
}

// exigirVezes é exigirAvisos para a conta que começa em zero.
func (a *ambiente) exigirVezes(quando, tipo string, vezes int, pessoas ...uuid.UUID) {
	a.t.Helper()
	if vezes == 0 {
		pessoas = nil
	}
	a.exigirAvisos(quando, tipo, vezes, pessoas...)
}

// TestRF67AnuladaDepoisDoPush: a dose da parada desfeita, registrada e anulada depois do
// `conferir_parada`, volta ao aviso de atraso comum, uma vez por anulação.
func TestRF67AnuladaDepoisDoPush(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	prescricao := a.prescreverEm(remedio, a.no(0, 6, 0), "08:00")
	a.voltarParada(a.gravarParada(remedio, a.no(0, 7, 55)), a.no(0, 8, 5), true)
	cuidadoras, responsavel := a.f.Cuidadoras[:], a.f.Responsavel

	conferir := func(quando string, anulacoes int) {
		t.Helper()
		a.exigirAvisos(quando, "conferir_parada", 1, a.toda()...)
		a.exigirAvisos(quando, "lembrete_dose", 0)
		a.exigirVezes(quando, "dose_atrasada", anulacoes, cuidadoras...)
		a.exigirVezes(quando, "dose_sem_registro", anulacoes, responsavel)
	}
	registrar := func(ocorrido time.Time) string {
		t.Helper()
		id := uuid.NewString()
		a.aceita(a.registrar(a.cuidadora, prescricao, a.no(0, 8, 0), ocorrido, "dada", "na_hora",
			objeto{"id": id, "confirmacoes": []string{"conferir_antes"}}))
		return id
	}
	anular := func(registro string) {
		t.Helper()
		a.resposta(a.chamar(a.resp, http.MethodPost, a.caminho("/registros/"+registro+"/anular"),
			objeto{"motivo": "Digitei errado"}), http.StatusOK)
	}

	a.passar(a.no(0, 8, 6)) // hora de lembrete, que a dose da parada desfeita não gera
	a.passar(a.no(0, 8, 20))
	conferir("depois do push", 0)

	primeiro := registrar(a.no(0, 8, 25))
	a.passar(a.no(0, 8, 35))
	conferir("com o registro", 0)

	anular(primeiro)
	a.passar(a.no(0, 8, 40))
	a.passar(a.no(0, 8, 45))
	conferir("depois da primeira anulação", 1)

	segundo := registrar(a.no(0, 8, 50))
	a.passar(a.no(0, 8, 52))
	anular(segundo)
	a.passar(a.no(0, 8, 55))
	a.passar(a.no(0, 9, 0))
	conferir("depois da segunda anulação", 2)
}
