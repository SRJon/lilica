package remedio

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
)

func caminhoDeDesfazer(remedio, parada string) string {
	return "/" + remedio + "/paradas/" + parada + "/desfazer"
}

func (c cenario) desfazer(t *testing.T, usuario, remedio, parada uuid.UUID, b corpo) *httptest.ResponseRecorder {
	t.Helper()
	return c.pedir(t, http.MethodPost, usuario, caminhoDeDesfazer(remedio.String(), parada.String()), b)
}

// parado cadastra um remédio com uma prescrição e o para há `atras`.
func (c cenario) parado(t *testing.T, nome string, atras time.Duration) (remedio, prescricao, parada uuid.UUID) {
	t.Helper()
	remedio = c.cadastrar(t, corpo{"nome": nome})
	prescricao = c.prescrever(t, remedio, amanha(t))
	return remedio, prescricao, c.parar(t, remedio, c.Responsavel, haPouco(atras))
}

// gravado conta o que o desfazer muda no banco inteiro, para o pedido que não pode gravar.
type gravado struct{ alteracoes, avisos, abertas, desfeitas, encerradas int }

func (c cenario) gravado(t *testing.T) gravado {
	t.Helper()
	return gravado{
		alteracoes: c.contarLinhas(t, `SELECT count(*) FROM alteracoes`),
		avisos:     c.contarLinhas(t, `SELECT count(*) FROM notificacoes`),
		abertas:    c.contarLinhas(t, `SELECT count(*) FROM paradas WHERE voltou_em IS NULL`),
		desfeitas:  c.contarLinhas(t, `SELECT count(*) FROM paradas WHERE desfeita`),
		encerradas: c.contarLinhas(t, `SELECT count(*) FROM prescricoes WHERE encerrada_em IS NOT NULL`),
	}
}

// recusar exige o erro e nenhuma gravação.
func (c cenario) recusar(t *testing.T, pedir func() *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	antes := c.gravado(t)
	conferirErro(t, pedir(), status, codigo, detalhe)
	if depois := c.gravado(t); depois != antes {
		t.Errorf("o pedido recusado gravou: %+v, antes %+v", depois, antes)
	}
}

// RF-44, RF-51 e RF-64: os dois papéis desfazem, e repetir devolve a ficha sem gravar.
func TestRotaDesfazer(t *testing.T) {
	c := novoCenario(t)
	for nome, usuario := range map[string]uuid.UUID{"responsavel": c.Responsavel, "cuidadora": c.Cuidadoras[0]} {
		t.Run(nome, func(t *testing.T) {
			remedio, prescricao, parada := c.parado(t, "Remédio de "+nome, 24*time.Hour-5*time.Minute)
			// Com estoque, a volta não abre reposição, que teria o próprio aviso.
			c.contar(t, remedio, "100")
			conferir := func(w *httptest.ResponseRecorder) {
				t.Helper()
				f := lerFicha(t, w, http.StatusOK)
				var bruto map[string]json.RawMessage
				if err := json.Unmarshal(w.Body.Bytes(), &bruto); err != nil {
					t.Fatal(err)
				}
				if string(bruto["parada"]) != "null" {
					t.Errorf("parada = %s, esperado presente e nula", bruto["parada"])
				}
				if f.ID != remedio || len(f.Prescricoes) != 1 || f.Prescricoes[0].ID != prescricao ||
					!slices.Equal(f.Prescricoes[0].Horarios, []string{"20:00"}) || f.Prescricoes[0].EncerradaEm != nil {
					t.Errorf("ficha = %+v, esperado o remédio com a mesma prescrição", f)
				}
			}
			antes := c.gravado(t)
			conferir(c.desfazer(t, usuario, remedio, parada, corpo{}))
			depois := c.gravado(t)
			// O aviso vai às outras três pessoas da família.
			esperado := gravado{antes.alteracoes + 1, antes.avisos + 3, antes.abertas - 1, antes.desfeitas + 1, antes.encerradas - 1}
			if depois != esperado {
				t.Errorf("gravado = %+v, esperado %+v", depois, esperado)
			}
			if n := c.contarLinhas(t, `SELECT count(*) FROM paradas WHERE id = $1 AND voltou_por = $2`, parada, usuario); n != 1 {
				t.Error("a volta não ficou no nome de quem pediu")
			}

			conferir(c.desfazer(t, usuario, remedio, parada, corpo{}))
			if repetido := c.gravado(t); repetido != depois {
				t.Errorf("a repetição gravou: %+v, antes %+v", repetido, depois)
			}
		})
	}
}

func TestRotaDesfazerErros(t *testing.T) {
	c := novoCenario(t)
	pedido := func(remedio, parada uuid.UUID, b corpo) func() *httptest.ResponseRecorder {
		return func() *httptest.ResponseRecorder { return c.desfazer(t, c.Cuidadoras[0], remedio, parada, b) }
	}
	t.Run("nao_encontrado", func(t *testing.T) {
		remedio, _, parada := c.parado(t, "Parado", time.Hour)
		outro := c.cadastrar(t, corpo{"nome": "Outro"})
		for nome, caminho := range map[string]string{
			"parada que não existe":   caminhoDeDesfazer(remedio.String(), uuid.NewString()),
			"parada de outro remédio": caminhoDeDesfazer(outro.String(), parada.String()),
			"parada fora do formato":  caminhoDeDesfazer(remedio.String(), "nao-e-id"),
			"remédio fora do formato": caminhoDeDesfazer("nao-e-id", parada.String()),
		} {
			t.Run(nome, func(t *testing.T) {
				c.recusar(t, func() *httptest.ResponseRecorder {
					return c.pedir(t, http.MethodPost, c.Responsavel, caminho, corpo{})
				}, http.StatusNotFound, "nao_encontrado", "")
			})
		}
	})
	// RF-44
	t.Run("prazo_encerrado", func(t *testing.T) {
		remedio, _, parada := c.parado(t, "Vencido", 24*time.Hour+time.Second)
		c.recusar(t, pedido(remedio, parada, corpo{}), http.StatusConflict, "prazo_encerrado", "")
	})
	// RF-46
	t.Run("remedio_em_uso", func(t *testing.T) {
		remedio, _, parada := c.parado(t, "Voltou com dose nova", time.Hour)
		c.executar(t, `UPDATE paradas SET voltou_em = now(), voltou_por = $2 WHERE id = $1`, parada, c.Responsavel)
		nova := c.prescrever(t, remedio, amanha(t))
		c.recusar(t, pedido(remedio, parada, corpo{}), http.StatusConflict, "remedio_em_uso", "")
		if f := c.ficha(t, remedio); len(f.Prescricoes) != 1 || f.Prescricoes[0].ID != nova {
			t.Errorf("prescrições = %+v, esperado só a dose nova", f.Prescricoes)
		}
	})
	// RF-49
	t.Run("nome_repetido", func(t *testing.T) {
		remedio, _, parada := c.parado(t, "Repetido", time.Hour)
		c.cadastrar(t, corpo{"nome": "Repetido"})
		for _, b := range []corpo{{}, {"confirma_nome": false}} {
			c.recusar(t, pedido(remedio, parada, b), http.StatusConflict, "nome_repetido", "")
		}
		if f := lerFicha(t, pedido(remedio, parada, corpo{"confirma_nome": true})(), http.StatusOK); f.Parada != nil {
			t.Errorf("parada = %+v, esperado nula depois da confirmação", f.Parada)
		}
	})
}

func TestRotaDesfazerCorpo(t *testing.T) {
	c := novoCenario(t)
	remedio, _, parada := c.parado(t, "Parado", time.Hour)
	for _, caso := range []struct {
		nome    string
		b       corpo
		detalhe string
	}{
		{"chave desconhecida", corpo{"motivo": "engano"}, "motivo"},
		{"chave em maiúsculas", corpo{"CONFIRMA_NOME": true}, "CONFIRMA_NOME"},
		{"tipo errado", corpo{"confirma_nome": "sim"}, "confirma_nome"},
		{"corpo nulo", nil, "corpo"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			c.recusar(t, func() *httptest.ResponseRecorder {
				return c.desfazer(t, c.Responsavel, remedio, parada, caso.b)
			}, http.StatusUnprocessableEntity, "entrada_invalida", caso.detalhe)
		})
	}
	lerFicha(t, c.desfazer(t, c.Responsavel, remedio, parada, corpo{}), http.StatusOK)
}

// A resposta à parada alheia é igual à da que não existe.
func TestRotaDesfazerOutraFamilia(t *testing.T) {
	a := novoCenario(t)
	b := a.outraFamilia(t)
	meu, _, _ := a.parado(t, "Meu", time.Hour)
	alheio, _, parada := b.parado(t, "Alheio", time.Hour)
	inexistente := a.desfazer(t, a.Responsavel, uuid.New(), uuid.New(), corpo{}).Body.String()

	naPorta := a
	naPorta.Paciente = b.Paciente
	for nome, pedir := range map[string]func() *httptest.ResponseRecorder{
		"remédio e parada alheios": func() *httptest.ResponseRecorder { return a.desfazer(t, a.Responsavel, alheio, parada, corpo{}) },
		"só a parada alheia":       func() *httptest.ResponseRecorder { return a.desfazer(t, a.Responsavel, meu, parada, corpo{}) },
		"paciente alheio":          func() *httptest.ResponseRecorder { return naPorta.desfazer(t, a.Responsavel, alheio, parada, corpo{}) },
	} {
		t.Run(nome, func(t *testing.T) {
			var w *httptest.ResponseRecorder
			a.recusar(t, func() *httptest.ResponseRecorder { w = pedir(); return w }, http.StatusNotFound, "nao_encontrado", "")
			if w.Body.String() != inexistente {
				t.Errorf("resposta = %s, esperado igual à da parada que não existe: %s", w.Body, inexistente)
			}
		})
	}
	lerFicha(t, b.desfazer(t, b.Responsavel, alheio, parada, corpo{}), http.StatusOK)
}
