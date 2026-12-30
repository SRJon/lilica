package aceite

import (
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/SRJon/lilica/backend/internal/push"
)

const motivoDaVolta = "voltou a ser usado"

// pedidoDeParada é o corpo da parada com o motivo comum.
func pedidoDeParada(id uuid.UUID) objeto {
	return objeto{"id": id.String(), "motivo": motivo}
}

// pararJa para o remédio pela rota, exige 201 e devolve o id da parada.
func (a *ambiente) pararJa(token string, remedio uuid.UUID) uuid.UUID {
	a.t.Helper()
	id := uuid.New()
	a.resposta(a.parar(token, remedio, id, pedidoDeParada(id)), http.StatusCreated)
	return id
}

// voltarComDose traz o remédio de volta com dose nova, pela rota.
func (a *ambiente) voltarComDose(token string, remedio, parada uuid.UUID) {
	a.t.Helper()
	corpo := novaFixa("08:00")
	corpo["parada"] = parada.String()
	a.resposta(a.criarPrescricao(token, remedio, corpo), http.StatusCreated)
}

// historicoDe devolve as alterações do remédio com o motivo, no item do tipo `remedio`.
func (a *ambiente) historicoDe(remedio uuid.UUID, motivo string) []objeto {
	a.t.Helper()
	corpo := a.resposta(a.chamar(a.resp, http.MethodGet, a.emRemedio(remedio, "/alteracoes"), nil), http.StatusOK)
	return slices.DeleteFunc(lista(corpo, "itens"), func(i objeto) bool {
		return i["motivo"] != motivo || i["item_tipo"] != "remedio"
	})
}

func (a *ambiente) exigirConta(oque string, quer int, sql string, args ...any) {
	a.t.Helper()
	if n := a.conta(sql, args...); n != quer {
		a.t.Errorf("%s = %d, quer %d", oque, n, quer)
	}
}

// TestRF39Parar: parar tira as doses de Hoje e dispensa a reposição em curso. O saldo continua
// igual, e o frasco continua aberto, sem aviso de vencimento.
func TestRF39Parar(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	a.prescrever(remedio, "08:00", "20:00")
	// O outro segue em uso. Ele prova que a parada não atinge o vizinho e que o aviso de
	// vencimento sairia.
	outro := a.novoRemedio("Outro Remédio Fictício")
	a.prescreverEm(outro, a.no(0, 6, 0), "21:00")
	for _, r := range []uuid.UUID{remedio, outro} {
		a.exec(`INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, vence_em, autor_id)
			VALUES ($1, $2, $3, $4, $5::date, $6)`, uuid.New(), a.f.Paciente, r, a.no(-3, 9, 0), a.dia(a.no(2, 0, 0)), a.f.Responsavel)
	}
	a.exec(`INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, 7.5, 'entrada', $4, $5)`, uuid.New(), a.f.Paciente, remedio, a.no(-3, 9, 0), a.f.Responsavel)
	reposicao := uuid.New()
	a.exec(`INSERT INTO reposicoes (id, paciente_id, remedio_id) VALUES ($1, $2, $3)`, reposicao, a.f.Paciente, remedio)
	antes := a.ficha(a.resp, remedio)

	a.pararJa(a.resp, remedio)

	for _, dia := range []string{a.dia(a.no(-1, 0, 0)), a.hoje()} {
		if doses := doDoRemedio(a.doses(a.resp, dia), remedio); len(doses) != 0 {
			t.Errorf("doses de %s do remédio parado na lista: %d, quer 0", dia, len(doses))
		}
	}
	if doses := doDoRemedio(a.doses(a.resp, a.hoje()), outro); len(doses) != 1 {
		t.Errorf("doses de hoje do remédio em uso = %d, quer 1", len(doses))
	}
	depois := a.ficha(a.resp, remedio)
	if antes["saldo"] != depois["saldo"] {
		t.Errorf("saldo = %v depois da parada, quer %v", depois["saldo"], antes["saldo"])
	}
	if depois["embalagem_aberta"] == nil {
		t.Error("o frasco aberto sumiu da ficha")
	}

	// Antes do agendador, que também dispensaria: quem dispensa é a parada.
	a.exigirConta("reposição dispensada", 1,
		`SELECT count(*) FROM reposicoes WHERE id = $1 AND situacao = 'dispensada'`, reposicao)

	a.passar(a.no(0, 14, 0)) // refaz as reposições e avisa os frascos
	a.exigirConta("reposições do remédio parado", 1, `SELECT count(*) FROM reposicoes WHERE remedio_id = $1`, remedio)
	a.exigirAvisos("depois da parada", "frasco_vencendo", 1, a.f.Responsavel) // só o do outro
	for _, tipo := range tiposDeDose {
		a.exigirAvisos("depois da parada", tipo, 0)
	}
}

// TestRF51Reenvio: repetir parar e desfazer não duplica histórico nem push. Duas paradas ao mesmo
// tempo criam uma só.
func TestRF51Reenvio(t *testing.T) {
	t.Run("envio repetido", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		a.prescrever(remedio, "08:00")
		menosOAutor := a.f.Cuidadoras[:]

		id := a.pararJa(a.resp, remedio)
		a.resposta(a.parar(a.resp, remedio, id, pedidoDeParada(id)), http.StatusOK)
		a.exigirAvisos("parada repetida", "remedio_parado", 1, menosOAutor...)

		for range 2 {
			a.resposta(a.desfazer(a.resp, remedio, id, objeto{}), http.StatusOK)
		}
		a.exigirAvisos("desfazer repetido", "remedio_voltou", 1, menosOAutor...)

		// O envio atrasado da parada já desfeita não para o remédio de novo.
		a.resposta(a.parar(a.resp, remedio, id, pedidoDeParada(id)), http.StatusOK)
		a.exigirAvisos("parada repetida depois do desfazer", "remedio_parado", 1, menosOAutor...)
		a.exigirConta("paradas", 1, `SELECT count(*) FROM paradas WHERE remedio_id = $1 AND desfeita`, remedio)
		a.exigirConta("paradas no total", 1, `SELECT count(*) FROM paradas WHERE remedio_id = $1`, remedio)
		if n := len(a.historicoDe(remedio, motivo)); n != 1 {
			t.Errorf("paradas no histórico = %d, quer 1", n)
		}
		if n := len(a.historicoDe(remedio, motivoDaVolta)); n != 1 {
			t.Errorf("voltas no histórico = %d, quer 1", n)
		}
	})

	t.Run("id de outro remédio ou de outra pessoa", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio, outro := a.novoRemedio(nomeRemedio), a.novoRemedio("Remédio Fictício Dois")
		a.prescrever(remedio, "08:00")
		a.prescrever(outro, "08:00")
		id := a.pararJa(a.resp, remedio)

		a.erro(a.parar(a.resp, outro, id, pedidoDeParada(id)), http.StatusConflict, "id_em_uso")
		a.erro(a.parar(a.cuidadora, remedio, id, pedidoDeParada(id)), http.StatusConflict, "id_em_uso")
		a.erro(a.desfazer(a.resp, outro, id, objeto{}), http.StatusNotFound, "nao_encontrado")
		a.exigirConta("paradas do outro remédio", 0, `SELECT count(*) FROM paradas WHERE remedio_id = $1`, outro)
		a.exigirConta("paradas ainda abertas", 1, `SELECT count(*) FROM paradas WHERE id = $1 AND voltou_em IS NULL`, id)
	})

	t.Run("duas paradas ao mesmo tempo", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		a.prescrever(remedio, "08:00")
		pedir := func(token string) func() *httptest.ResponseRecorder {
			id := uuid.New()
			return func() *httptest.ResponseRecorder { return a.parar(token, remedio, id, pedidoDeParada(id)) }
		}
		respostas := emParalelo(pedir(a.resp), pedir(a.cuidadora))
		status := []int{respostas[0].Code, respostas[1].Code}
		slices.Sort(status)
		if !slices.Equal(status, []int{http.StatusOK, http.StatusCreated}) {
			t.Errorf("status = %v, quer um 200 e um 201", status)
		}
		a.exigirConta("paradas", 1, `SELECT count(*) FROM paradas WHERE remedio_id = $1`, remedio)
		if n := len(a.historicoDe(remedio, motivo)); n != 1 {
			t.Errorf("paradas no histórico = %d, quer 1", n)
		}
		if n := a.avisos("remedio_parado"); n != 3 {
			t.Errorf("avisos de remedio_parado = %d, quer 3: os quatro membros menos o autor", n)
		}
	})
}

// exigirHistorico confere a única linha do motivo: autor, item e a hora da parada no lado certo.
func (a *ambiente) exigirHistorico(remedio, parada, autor uuid.UUID, motivo, comHora, semHora string) {
	a.t.Helper()
	itens := a.historicoDe(remedio, motivo)
	if len(itens) != 1 {
		a.t.Fatalf("linhas de %q no histórico = %d, quer 1", motivo, len(itens))
	}
	item := itens[0]
	if quem, _ := item["autor"].(objeto); quem["id"] != autor.String() {
		a.t.Errorf("%q: autor = %v, quer %s", motivo, quem["id"], autor)
	}
	if item["item_id"] != remedio.String() {
		a.t.Errorf("%q: item_id = %v, quer o remédio", motivo, item["item_id"])
	}
	vazio, _ := item[semHora].(objeto)
	if valor, existe := vazio["parado_em"]; !existe || valor != nil {
		a.t.Errorf("%q: %s = %v, quer parado_em nulo", motivo, semHora, item[semHora])
	}
	cheio, _ := item[comHora].(objeto)
	texto, _ := cheio["parado_em"].(string)
	hora, err := time.Parse(time.RFC3339, texto)
	if err != nil {
		a.t.Fatalf("%q: %s = %v, quer parado_em com a hora", motivo, comHora, item[comHora])
	}
	var gravada time.Time
	if err := a.pool.QueryRow(a.t.Context(), `SELECT parado_em FROM paradas WHERE id = $1`, parada).Scan(&gravada); err != nil {
		a.t.Fatal(err)
	}
	if math.Abs(hora.Sub(gravada).Seconds()) >= 1 {
		a.t.Errorf("%q: parado_em = %s, quer %s", motivo, hora, gravada)
	}
}

// TestRF52Motivo: parar sem motivo é recusado, e nada se grava. A parada e a volta ficam no
// histórico, com autor e hora.
func TestRF52Motivo(t *testing.T) {
	t.Run("sem motivo", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		a.prescrever(remedio, "08:00")
		for nome, corpo := range map[string]objeto{
			"ausente":   {"id": uuid.NewString()},
			"vazio":     {"id": uuid.NewString(), "motivo": ""},
			"só espaço": {"id": uuid.NewString(), "motivo": "   "},
		} {
			w := a.parar(a.resp, remedio, uuid.Nil, corpo)
			if w.Code != http.StatusUnprocessableEntity {
				t.Errorf("motivo %s: status = %d, quer 422", nome, w.Code)
				continue
			}
			if detalhe, _ := a.erro(w, http.StatusUnprocessableEntity, "entrada_invalida")["detalhe"].(string); !strings.Contains(detalhe, "motivo") {
				t.Errorf("motivo %s: detalhe = %q, quer motivo", nome, detalhe)
			}
		}
		a.exigirConta("paradas", 0, `SELECT count(*) FROM paradas WHERE remedio_id = $1`, remedio)
		a.exigirConta("prescrições ativas", 1,
			`SELECT count(*) FROM prescricoes WHERE remedio_id = $1 AND encerrada_em IS NULL`, remedio)
		a.exigirAvisos("sem motivo", "remedio_parado", 0)
	})

	voltas := map[string]func(a *ambiente, remedio, parada uuid.UUID){
		"histórico com desfazer": func(a *ambiente, remedio, parada uuid.UUID) {
			a.t.Helper()
			a.resposta(a.desfazer(a.resp, remedio, parada, objeto{}), http.StatusOK)
		},
		"histórico com dose nova": func(a *ambiente, remedio, parada uuid.UUID) {
			a.t.Helper()
			a.voltarComDose(a.resp, remedio, parada)
		},
	}
	for nome, voltar := range voltas {
		t.Run(nome, func(t *testing.T) {
			a := novoAmbiente(t)
			remedio := a.novoRemedio(nomeRemedio)
			a.prescrever(remedio, "08:00")
			parada := a.pararJa(a.cuidadora, remedio)
			a.exigirHistorico(remedio, parada, a.f.Cuidadoras[0], motivo, "valor_novo", "valor_antigo")
			voltar(a, remedio, parada)
			a.exigirHistorico(remedio, parada, a.f.Responsavel, motivoDaVolta, "valor_antigo", "valor_novo")
		})
	}
}

// TestRF53Push: o push de parada e o de volta vão aos membros ativos, menos ao autor, no lugar do
// `prescricao_alterada`. O texto é o da spec, sem nome de remédio nem de pessoa.
func TestRF53Push(t *testing.T) {
	a := novoAmbiente(t)
	a.exec(`UPDATE membros SET situacao = 'removido' WHERE paciente_id = $1 AND usuario_id = $2`,
		a.f.Paciente, a.f.Cuidadoras[2])
	autora, colega, responsavel := a.f.Cuidadoras[0], a.f.Cuidadoras[1], a.f.Responsavel
	remedio := a.novoRemedio(nomeRemedio)
	a.prescrever(remedio, "08:00")

	primeira := a.pararJa(a.cuidadora, remedio)
	a.exigirAvisos("a cuidadora parou", "remedio_parado", 1, responsavel, colega)
	// Só o responsável e a autora têm aparelho.
	if quer := (push.Envio{Token: a.aparelhos[responsavel], Tipo: "remedio_parado"}); !slices.Equal(a.despachar(), []push.Envio{quer}) {
		t.Errorf("envios = %v, quer só o do responsável", a.emissor.Envios())
	}

	a.resposta(a.desfazer(a.cuidadora, remedio, primeira, objeto{}), http.StatusOK)
	a.exigirAvisos("a cuidadora desfez", "remedio_voltou", 1, responsavel, colega)

	segunda := a.pararJa(a.cuidadora, remedio)
	a.exigirAvisos("a cuidadora parou de novo", "remedio_parado", 2, responsavel, colega)
	a.voltarComDose(a.cuidadora, remedio, segunda)
	a.exigirAvisos("a cuidadora voltou com dose nova", "remedio_voltou", 2, responsavel, colega)
	a.exigirAvisos("parada e volta", "prescricao_alterada", 0)

	outro := a.novoRemedio("Outro Remédio Fictício")
	a.prescrever(outro, "08:00")
	a.pararJa(a.resp, outro)
	if n := a.conta(`SELECT count(*) FROM notificacoes WHERE tipo = 'remedio_parado' AND destinatario_id = $1`, autora); n != 1 {
		t.Errorf("avisos à cuidadora quando o responsável para = %d, quer 1", n)
	}
	if n := a.conta(`SELECT count(*) FROM notificacoes WHERE tipo = 'remedio_parado' AND destinatario_id = $1`, responsavel); n != 2 {
		t.Errorf("avisos ao responsável = %d, quer 2: o autor não recebe a própria parada", n)
	}

	for tipo, quer := range map[push.Tipo][2]string{
		"remedio_parado": {"Remédio parado", "Um remédio parou de ser usado. Confira no app antes da próxima dose."},
		"remedio_voltou": {"Remédio de volta", "Um remédio voltou a ser usado. Confira no app antes da próxima dose."},
	} {
		if titulo, texto, _ := push.TextoDe(tipo); titulo != quer[0] || texto != quer[1] {
			t.Errorf("texto de %s = %q, %q", tipo, titulo, texto)
		}
	}
}

// TestRF63PrescricaoConcorrente: a prescrição nova concorrente com a parada termina encerrada por
// ela ou recusada. O remédio parado nunca fica com dose ativa.
func TestRF63PrescricaoConcorrente(t *testing.T) {
	const ativas = `SELECT count(*) FROM prescricoes WHERE remedio_id = $1 AND encerrada_em IS NULL`
	const presas = `SELECT count(*) FROM prescricoes WHERE id = $1 AND encerrada_em IS NOT NULL AND parada_id = $2`

	t.Run("a prescrição vem antes", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		nova := novaFixa("20:00")
		a.resposta(a.criarPrescricao(a.resp, remedio, nova), http.StatusCreated)
		parada := a.pararJa(a.cuidadora, remedio)
		a.exigirConta("prescrição encerrada pela parada", 1, presas, nova["id"], parada)
		a.exigirConta("prescrições ativas", 0, ativas, remedio)
	})

	t.Run("a parada vem antes", func(t *testing.T) {
		a := novoAmbiente(t)
		remedio := a.novoRemedio(nomeRemedio)
		a.prescrever(remedio, "08:00")
		a.pararJa(a.cuidadora, remedio)
		a.erro(a.criarPrescricao(a.resp, remedio, novaFixa("20:00")), http.StatusConflict, "remedio_parado")
		a.exigirConta("prescrições ativas", 0, ativas, remedio)
	})

	t.Run("ao mesmo tempo", func(t *testing.T) {
		a := novoAmbiente(t)
		for rodada := range 10 {
			remedio := a.novoRemedio(fmt.Sprintf("Remédio Fictício da Rodada %d", rodada))
			a.prescrever(remedio, "08:00")
			parada, nova := uuid.New(), novaFixa("20:00")
			respostas := emParalelo(
				func() *httptest.ResponseRecorder {
					return a.parar(a.cuidadora, remedio, parada, pedidoDeParada(parada))
				},
				func() *httptest.ResponseRecorder { return a.criarPrescricao(a.resp, remedio, nova) },
			)
			a.resposta(respostas[0], http.StatusCreated)
			if respostas[1].Code == http.StatusCreated {
				a.exigirConta("prescrição encerrada pela parada", 1, presas, nova["id"], parada)
			} else {
				a.erro(respostas[1], http.StatusConflict, "remedio_parado")
			}
			a.exigirConta("prescrições ativas", 0, ativas, remedio)
		}
	})
}
