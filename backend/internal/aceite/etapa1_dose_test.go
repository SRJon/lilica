package aceite

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
)

// doseDadaNoBanco grava a dose dada e a baixa dela com a hora de gravação do fato. A rota
// gravaria perto do meio-dia, e a dose de antes da parada pareceria chegar pela fila.
func (a *ambiente) doseDadaNoBanco(remedio, prescricao uuid.UUID, previsto, ocorrido time.Time) {
	a.t.Helper()
	id := uuid.New()
	a.exec(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, gravado_em, dia, remedio_id,
			prescricao_id, prevista_para, resultado, quantidade)
		VALUES ($1, $2, 'dose', $3, $4, $4, $5::date, $6, $7, $8, 'dada', 1)`,
		id, a.f.Paciente, a.f.Responsavel, ocorrido, a.dia(ocorrido), remedio, prescricao, previsto)
	a.exec(`INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, gravado_em, autor_id)
		VALUES ($1, $2, $3, -1, 'dose', $4, $5, $5, $6)`, uuid.New(), a.f.Paciente, remedio, id, ocorrido, a.f.Responsavel)
}

// voltaComDose traz o remédio de volta pela rota, com dose nova, e devolve o id dela.
func (a *ambiente) voltaComDose(token string, remedio, parada uuid.UUID, horarios ...string) uuid.UUID {
	a.t.Helper()
	corpo := novaFixa(horarios...)
	corpo["parada"] = parada.String()
	a.resposta(a.criarPrescricao(token, remedio, corpo), http.StatusCreated)
	return uuid.MustParse(corpo["id"].(string))
}

// cobraRelatosEBaixas confere quantos relatos e quantas baixas de dose o remédio tem.
func (a *ambiente) cobraRelatosEBaixas(remedio uuid.UUID, relatos, baixas int) {
	a.t.Helper()
	if n := a.conta(`SELECT count(*) FROM registros WHERE remedio_id = $1`, remedio); n != relatos {
		a.t.Errorf("relatos gravados = %d, quer %d", n, relatos)
	}
	if n := a.conta(`SELECT count(*) FROM movimentos_estoque WHERE remedio_id = $1 AND motivo = 'dose'`, remedio); n != baixas {
		a.t.Errorf("baixas de estoque = %d, quer %d", n, baixas)
	}
}

// TestRF40DoseSemRegistroSome: dose sem registro de remédio parado some de hoje e de ontem e
// não gera aviso. A dose já registrada continua na lista.
func TestRF40DoseSemRegistroSome(t *testing.T) {
	t.Run("hoje e ontem", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		p := a.prescrever(remedio, "08:00", "09:00", "20:00")
		for _, dia := range []int{-1, 0} {
			a.doseDadaNoBanco(remedio, p, a.no(dia, 8, 0), a.no(dia, 8, 5))
		}
		a.gravarParada(remedio, a.no(0, 10, 0))

		for _, dia := range []int{-1, 0} {
			doses := doDoRemedio(a.doses(a.resp, a.dia(a.no(dia, 0, 0))), remedio)
			if len(doses) != 1 || !comSituacao(doses, a.no(dia, 8, 0), "dada") {
				t.Errorf("dia %+d: quer só a dose das 8h, dada. Veio %v", dia, doses)
			}
		}
		a.passar(a.no(0, 10, 5))
		if n := a.avisos(tiposDeDose...); n != 0 {
			t.Errorf("avisos de dose de remédio parado = %d, quer 0", n)
		}
	})
	t.Run("23h com parada à 0h10", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		a.prescrever(remedio, "23:00")
		a.gravarParada(remedio, a.no(0, 0, 10))

		for _, dia := range []int{-1, 0} {
			if doses := doDoRemedio(a.doses(a.resp, a.dia(a.no(dia, 0, 0))), remedio); len(doses) != 0 {
				t.Errorf("dia %+d: doses do remédio parado na lista = %v, quer nenhuma", dia, doses)
			}
		}
		a.passar(a.no(0, 0, 30))
		if n := a.avisos(tiposDeDose...); n != 0 {
			t.Errorf("avisos de dose de remédio parado = %d, quer 0", n)
		}
	})
}

// TestRF41FichaMostraSemRegistro: a ficha parada traz as doses de hoje e de ontem que venceram
// antes da parada. O registro com hora anterior a ela grava sem pergunta e tira a dose da ficha.
func TestRF41FichaMostraSemRegistro(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	p := a.prescrever(remedio, "08:00", "11:00")
	parada := a.gravarParada(remedio, a.no(0, 10, 0))

	semRegistro := lista(a.ficha(a.resp, remedio), "sem_registro")
	for _, quando := range []time.Time{a.no(-1, 8, 0), a.no(-1, 11, 0), a.no(0, 8, 0)} {
		if !contemPrevista(semRegistro, quando) {
			t.Errorf("sem_registro não traz a dose de %s", quando)
		}
	}
	if len(semRegistro) != 3 {
		t.Errorf("sem_registro = %v, quer 3 doses, sem a das 11h de hoje, posterior à parada", semRegistro)
	}

	for _, dia := range []int{-1, 0} {
		a.resposta(a.registrar(a.resp, p, a.no(dia, 8, 0), a.no(dia, 8, 5), "dada", "na_hora", nil), http.StatusCreated)
	}
	a.cobraRelatosEBaixas(remedio, 2, 2)
	semRegistro = lista(a.ficha(a.resp, remedio), "sem_registro")
	if len(semRegistro) != 1 || !contemPrevista(semRegistro, a.no(-1, 11, 0)) {
		t.Errorf("sem_registro depois dos registros = %v, quer só a das 11h de ontem", semRegistro)
	}

	// A volta com dose nova não tira da ficha a que segue sem registro, e a lista não a cobra.
	a.voltaComDose(a.resp, remedio, parada, "20:00")
	semRegistro = lista(a.ficha(a.resp, remedio), "sem_registro")
	if len(semRegistro) != 1 || !contemPrevista(semRegistro, a.no(-1, 11, 0)) {
		t.Errorf("sem_registro depois da volta = %v, quer só a das 11h de ontem", semRegistro)
	}
	if doses := doDoRemedio(a.doses(a.resp, a.dia(a.no(-1, 0, 0))), remedio); contemPrevista(doses, a.no(-1, 11, 0)) {
		t.Errorf("a dose das 11h de ontem voltou à lista: %v", doses)
	}
}

// TestRF42DoseDaFila: a dose dada antes da parada e enviada depois pela fila grava uma linha e
// uma baixa, mesmo repetida. Vale com o remédio parado, desfeito e de volta com dose nova.
func TestRF42DoseDaFila(t *testing.T) {
	casos := []struct {
		nome   string
		depois func(a *ambiente, remedio, parada uuid.UUID)
	}{
		{"parado", func(*ambiente, uuid.UUID, uuid.UUID) {}},
		{"desfeito", func(a *ambiente, _, parada uuid.UUID) { a.voltarParada(parada, a.no(0, 11, 0), true) }},
		{"de volta com dose nova", func(a *ambiente, remedio, parada uuid.UUID) {
			a.voltaComDose(a.resp, remedio, parada, "08:00", "20:00")
		}},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbiente(t)
			remedio := a.novoRemedio(nomeRemedio)
			p := a.prescrever(remedio, "08:00")
			caso.depois(a, remedio, a.gravarParada(remedio, a.no(0, 10, 0)))

			envio := objeto{"id": uuid.NewString()}
			for _, status := range []int{http.StatusCreated, http.StatusOK} { // o segundo é o reenvio
				a.resposta(a.registrar(a.resp, p, a.no(0, 8, 0), a.no(0, 8, 5), "dada", "fila", envio), status)
			}
			a.cobraRelatosEBaixas(remedio, 1, 1)
			if n := a.conta(`SELECT count(*) FROM registros WHERE remedio_id = $1 AND fora_do_limite`, remedio); n != 0 {
				t.Error("dose anterior à parada marcada fora do limite")
			}
			if caso.nome != "de volta com dose nova" {
				return
			}
			if doses := doDoRemedio(a.doses(a.resp, a.hoje()), remedio); !comSituacao(doses, a.no(0, 20, 0), "conferir_antes") {
				t.Errorf("a dose nova das 20h não está em conferir_antes: %v", doses)
			}
		})
	}

	t.Run("hora igual à da parada", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		p := a.prescrever(remedio, "08:00")
		a.exec(`INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, $3)`,
			a.f.Paciente, a.f.Cuidadoras[0], a.no(0, 7, 0))
		a.gravarParada(remedio, a.no(0, 10, 0))

		a.resposta(a.registrar(a.resp, p, a.no(0, 8, 0), a.no(0, 10, 0), "dada", "fila", nil), http.StatusCreated)
		a.cobraRelatosEBaixas(remedio, 1, 1)
		if n := a.conta(`SELECT count(*) FROM registros WHERE remedio_id = $1 AND fora_do_limite`, remedio); n != 1 {
			t.Errorf("relatos marcados fora do limite = %d, quer 1", n)
		}
		n := a.conta(`SELECT count(*) FROM notificacoes WHERE tipo = 'dose_fora_do_limite' AND destinatario_id = ANY($1)`,
			[]uuid.UUID{a.f.Responsavel, a.f.Cuidadoras[0]})
		if n != 2 {
			t.Errorf("avisos ao responsável e ao plantão = %d, quer 2", n)
		}
	})

	// O aparelho sem rede ainda mostra a dose do dia seguinte ao da parada. O limite é o último
	// dia previsto da prescrição, e não o dia em que ela parou.
	t.Run("prevista para o dia seguinte ao da parada", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		p := a.prescrever(remedio, "08:00")
		a.gravarParada(remedio, a.no(-1, 22, 0))

		a.resposta(a.registrar(a.resp, p, a.no(0, 8, 0), a.no(0, 8, 5), "dada", "fila", nil), http.StatusCreated)
		a.cobraRelatosEBaixas(remedio, 1, 1)
		if n := a.conta(`SELECT count(*) FROM registros WHERE remedio_id = $1 AND fora_do_limite`, remedio); n != 1 {
			t.Errorf("relatos marcados fora do limite = %d, quer 1", n)
		}
	})
	t.Run("prevista para depois do último dia", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		p := a.prescrever(remedio, "08:00")
		a.exec(`UPDATE prescricoes SET fim = $2::date, fim_previsto = $2::date WHERE id = $1`, p, a.no(-1, 0, 0).Format(time.DateOnly))
		a.gravarParada(remedio, a.no(-1, 22, 0))

		a.erro(a.registrar(a.resp, p, a.no(0, 8, 0), a.no(0, 8, 5), "dada", "fila", nil),
			http.StatusUnprocessableEntity, "entrada_invalida")
		a.cobraRelatosEBaixas(remedio, 0, 0)
	})

	for _, origem := range []string{"na_hora", "fila"} {
		for _, resultado := range []string{"recusada", "nao_dada"} {
			t.Run(resultado+" depois da parada, "+origem, func(t *testing.T) {
				a := novoAmbiente(t)
				remedio := a.novoRemedio(nomeRemedio)
				p := a.prescrever(remedio, "08:00")
				a.gravarParada(remedio, a.no(0, 10, 0))

				a.resposta(a.registrar(a.resp, p, a.no(0, 8, 0), a.no(0, 11, 0), resultado, origem,
					objeto{"motivo": "Estava com enjoo"}), http.StatusCreated)
				a.cobraRelatosEBaixas(remedio, 1, 0)
			})
		}
	}
}

// TestRF43DoseNaHora: dose dada na hora, depois da parada, volta 409 com a hora da parada e o
// autor dela. O mesmo envio, confirmado, grava, baixa, marca e avisa.
func TestRF43DoseNaHora(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	p := a.prescrever(remedio, "08:00")
	a.gravarParada(remedio, a.no(0, 10, 5))

	envio := objeto{"id": uuid.NewString()}
	corpo := a.erro(a.registrar(a.cuidadora, p, a.no(0, 8, 0), a.no(0, 11, 0), "dada", "na_hora", envio),
		http.StatusConflict, "fora_do_limite")
	const frase = "Este remédio parou de ser usado às 10h05, por Responsável Fictício."
	if corpo["detalhe"] != frase {
		t.Errorf("detalhe = %q, quer %q", corpo["detalhe"], frase)
	}
	a.cobraRelatosEBaixas(remedio, 0, 0)

	envio["confirmacoes"] = []string{"fora_do_limite"}
	a.resposta(a.registrar(a.cuidadora, p, a.no(0, 8, 0), a.no(0, 11, 0), "dada", "na_hora", envio), http.StatusCreated)
	a.cobraRelatosEBaixas(remedio, 1, 1)
	if n := a.conta(`SELECT count(*) FROM registros WHERE remedio_id = $1 AND fora_do_limite`, remedio); n != 1 {
		t.Errorf("relatos marcados fora do limite = %d, quer 1", n)
	}
	if n := a.avisos("dose_fora_do_limite"); n == 0 {
		t.Error("nenhum aviso de dose fora do limite")
	}
}

// TestRF45DentroDaParadaDesfeita: a dose com horário dentro de qualquer parada desfeita fica em
// conferir_antes, sem lembrete e sem aviso de atraso. A vencida antes da parada volta atrasada.
func TestRF45DentroDaParadaDesfeita(t *testing.T) {
	t.Run("dentro da parada", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		a.prescrever(remedio, "08:00")
		a.voltarParada(a.gravarParada(remedio, a.no(0, 7, 55)), a.no(0, 8, 5), true)
		// Os três instantes são os do lembrete, do atraso e do aviso ao responsável.
		// A dose de ontem já passou das 24 horas que o agendador alcança.
		for _, minuto := range []int{6, 20, 35} {
			a.passar(a.no(0, 8, minuto))
		}
		// A segunda parada desfeita não tira a dose da primeira.
		a.voltarParada(a.gravarParada(remedio, a.no(0, 9, 0)), a.no(0, 9, 30), true)
		a.passar(a.no(0, 9, 50))
		if n := a.avisos(tiposDeDose...); n != 0 {
			t.Errorf("avisos comuns da dose dentro da parada = %d, quer 0", n)
		}
		dose := doseNo(doDoRemedio(a.doses(a.resp, a.hoje()), remedio), a.no(0, 8, 0))
		if dose["situacao"] != "conferir_antes" || dose["conferir_por"] != "parada" {
			t.Errorf("dose das 8h = %v, quer conferir_antes por parada", dose)
		}
	})
	// A hora da parada está dentro do intervalo, e a da volta está fora.
	t.Run("bordas do intervalo", func(t *testing.T) {
		for _, borda := range []struct {
			parou, voltou int // minutos depois das 7h
			situacao      string
		}{{60, 65, "conferir_antes"}, {55, 60, "atrasada"}} {
			a := novoAmbiente(t)
			remedio := a.novoRemedio(nomeRemedio)
			a.prescrever(remedio, "08:00")
			a.voltarParada(a.gravarParada(remedio, a.no(0, 7, borda.parou)), a.no(0, 7, borda.voltou), true)
			if doses := doDoRemedio(a.doses(a.resp, a.hoje()), remedio); !comSituacao(doses, a.no(0, 8, 0), borda.situacao) {
				t.Errorf("parada às 7h+%dmin, volta às 7h+%dmin: %v, quer a das 8h %s", borda.parou, borda.voltou, doses, borda.situacao)
			}
		}
	})
	t.Run("vencida antes da parada", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		a.prescrever(remedio, "07:00")
		a.voltarParada(a.gravarParada(remedio, a.no(0, 7, 55)), a.no(0, 8, 5), true)
		a.passar(a.no(0, 8, 6))
		if n := a.avisos("dose_atrasada"); n != len(a.f.Cuidadoras) {
			t.Errorf("avisos de atraso da dose anterior à parada = %d, quer %d", n, len(a.f.Cuidadoras))
		}
		if doses := doDoRemedio(a.doses(a.resp, a.hoje()), remedio); !comSituacao(doses, a.no(0, 7, 0), "atrasada") {
			t.Errorf("a dose das 7h não está atrasada: %v", doses)
		}
	})
}

// TestRF50ConflitoDeParado: o conflito de remédio parado aceita resposta, e a de dose a mais
// baixa o estoque. O segundo relato chega antes ou depois da parada.
func TestRF50ConflitoDeParado(t *testing.T) {
	for _, depois := range []bool{false, true} {
		nome := "conflito anterior à parada"
		if depois {
			nome = "conflito que chega pela fila"
		}
		t.Run(nome, func(t *testing.T) {
			a := novoAmbiente(t)
			remedio := a.novoRemedio(nomeRemedio)
			p := a.prescrever(remedio, "08:00")
			a.doseDadaNoBanco(remedio, p, a.no(0, 8, 0), a.no(0, 8, 5))
			if depois {
				a.gravarParada(remedio, a.no(0, 10, 0))
			}
			a.resposta(a.registrar(a.cuidadora, p, a.no(0, 8, 0), a.no(0, 8, 10), "dada", "fila", nil), http.StatusCreated)
			if !depois {
				a.gravarParada(remedio, a.no(0, 10, 0))
			}
			a.cobraRelatosEBaixas(remedio, 2, 1)

			a.resposta(a.chamar(a.resp, http.MethodPost, a.caminho("/doses/"+a.registroDe(p, true).String()+"/resolver"),
				objeto{"resposta": "dose_a_mais"}), http.StatusOK)
			if n := a.conta(`SELECT count(*) FROM movimentos_estoque WHERE remedio_id = $1 AND motivo = 'dose'`, remedio); n != 2 {
				t.Errorf("baixas depois da resposta = %d, quer 2", n)
			}
		})
	}
}

// TestRF65VoltaNoMesmoDia: dose das 8h dada, parada às 10h e volta com 8h e 20h. Hoje mostra
// só a das 8h, dada, e a das 20h da dose nova, pendente.
func TestRF65VoltaNoMesmoDia(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	antiga := a.prescrever(remedio, "08:00", "20:00")
	a.doseDadaNoBanco(remedio, antiga, a.no(0, 8, 0), a.no(0, 8, 5))
	nova := a.voltaComDose(a.resp, remedio, a.gravarParada(remedio, a.no(0, 10, 0)), "08:00", "20:00")

	doses := doDoRemedio(a.doses(a.resp, a.hoje()), remedio)
	if len(doses) != 2 || !comSituacao(doses, a.no(0, 8, 0), "dada") || !comSituacao(doses, a.no(0, 20, 0), "pendente") {
		t.Fatalf("doses de hoje = %v, quer a das 8h dada e a das 20h pendente", doses)
	}
	if id := doseNo(doses, a.no(0, 20, 0))["prescricao_id"]; id != nova.String() {
		t.Errorf("a das 20h é da prescrição %v, quer a nova", id)
	}
}
