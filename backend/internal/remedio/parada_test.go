package remedio

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/parada"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// haPouco é uma hora do passado na precisão do banco.
func haPouco(atras time.Duration) time.Time {
	return time.Now().UTC().Truncate(time.Microsecond).Add(-atras)
}

func (c cenario) parar(t *testing.T, remedio, autor uuid.UUID, em time.Time) uuid.UUID {
	t.Helper()
	return testebanco.Parada(t, c.pool, testebanco.NovaParada{Paciente: c.Paciente, Remedio: remedio, Autor: autor, Em: em})
}

func (c cenario) listaToda(t *testing.T) (l lista, bruto map[string]json.RawMessage) {
	t.Helper()
	w := c.pedir(t, http.MethodGet, c.Cuidadoras[0], "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("lista = %d %s", w.Code, w.Body)
	}
	for _, destino := range []any{&l, &bruto} {
		if err := json.Unmarshal(w.Body.Bytes(), destino); err != nil {
			t.Fatal(err)
		}
	}
	return l, bruto
}

// membro é a responsável, no fuso do paciente fictício.
func (c cenario) membro(t *testing.T) acesso.Membro {
	t.Helper()
	fuso, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		t.Fatal(err)
	}
	return acesso.Membro{Usuario: c.Responsavel, Paciente: c.Paciente, Papel: "responsavel", Fuso: fuso}
}

// fichaEm monta a ficha com o relógio em `agora`.
func (c cenario) fichaEm(t *testing.T, id uuid.UUID, agora time.Time) (f ficha) {
	t.Helper()
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		r, err := ler(t.Context(), tx, c.membro(t), id)
		if err != nil {
			return err
		}
		f, err = montarFicha(t.Context(), tx, c.membro(t), r, agora)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return f
}

// RF-55
func TestListaSeparaParados(t *testing.T) {
	c := novoCenario(t)
	emUso := c.cadastrar(t, corpo{"nome": "Em uso"})
	antigo := c.cadastrar(t, corpo{"nome": "Parado antes"})
	recente := c.cadastrar(t, corpo{"nome": "Parado depois"})
	voltou := c.cadastrar(t, corpo{"nome": "Voltou"})
	cedo, tarde := haPouco(48*time.Hour), haPouco(time.Hour)
	paradaAntiga := c.parar(t, antigo, c.Responsavel, cedo)
	paradaRecente := c.parar(t, recente, c.Cuidadoras[1], tarde)
	testebanco.Parada(t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: voltou, Autor: c.Responsavel, Em: cedo, VoltouEm: tarde,
	})
	b := c.outraFamilia(t)
	b.parar(t, b.cadastrar(t, corpo{"nome": "De outra família"}), b.Responsavel, tarde)

	l, _ := c.listaToda(t)
	ids := []uuid.UUID{}
	for _, i := range l.Itens {
		ids = append(ids, i.ID)
	}
	if !slices.Equal(ids, []uuid.UUID{emUso, voltou}) {
		t.Errorf("itens = %v, esperado só os dois em uso", ids)
	}
	resumo := func(id, autor uuid.UUID, nome string, em time.Time) resumoDaParada {
		return resumoDaParada{
			ID: id, Autor: pessoa{ID: autor, Nome: nome}, ParadoEm: em, Motivo: "motivo fictício", DesfazerAte: em.Add(24 * time.Hour),
		}
	}
	esperados := []remedioParado{
		{ID: recente, Nome: "Parado depois", Parada: resumo(paradaRecente, c.Cuidadoras[1], "Cuidadora Dois", tarde)},
		{ID: antigo, Nome: "Parado antes", Parada: resumo(paradaAntiga, c.Responsavel, "Responsável Fictício", cedo)},
	}
	if !slices.Equal(l.Parados, esperados) {
		t.Errorf("parados = %+v\nesperado %+v", l.Parados, esperados)
	}
}

func TestListaSemParados(t *testing.T) {
	c := novoCenario(t)
	c.cadastrar(t, nil)
	if _, bruto := c.listaToda(t); string(bruto["parados"]) != "[]" {
		t.Errorf("parados = %s, esperado lista vazia", bruto["parados"])
	}
}

// RF-64
func TestFichaParada(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	trocada := c.prescrever(t, id, amanha(t).AddDate(0, 0, -5))
	atual := c.prescrever(t, id, amanha(t).AddDate(0, 0, -3))
	c.executar(t, `UPDATE prescricoes SET encerrada_em = now() - interval '2 days', substituida_por = $2 WHERE id = $1`, trocada, atual)
	c.executar(t, `UPDATE prescricoes SET serie_id = (SELECT serie_id FROM prescricoes WHERE id = $2) WHERE id = $1`, atual, trocada)
	em := haPouco(time.Hour)
	aberta := c.parar(t, id, c.Cuidadoras[1], em)

	w := c.pedir(t, http.MethodGet, c.Cuidadoras[0], "/"+id.String(), nil)
	p := lerFicha(t, w, http.StatusOK).Parada
	if p == nil {
		t.Fatalf("ficha = %s, esperado com a parada", w.Body)
	}
	esperado := resumoDaParada{
		ID: aberta, Autor: pessoa{ID: c.Cuidadoras[1], Nome: "Cuidadora Dois"}, ParadoEm: em,
		Motivo: "motivo fictício", DesfazerAte: em.Add(24 * time.Hour),
	}
	if p.resumoDaParada != esperado {
		t.Errorf("parada = %+v\nesperado %+v", p.resumoDaParada, esperado)
	}
	if len(p.Prescricoes) != 1 || p.Prescricoes[0].ID != atual {
		t.Fatalf("prescrições da parada = %+v, esperado só a que ela encerrou", p.Prescricoes)
	}
	e := p.Prescricoes[0]
	if e.EncerradaEm == nil || !e.EncerradaEm.Equal(em) || !e.TemAnterior || !slices.Equal(e.Horarios, []string{"20:00"}) ||
		e.Autor != (pessoa{ID: c.Responsavel, Nome: "Responsável Fictício"}) {
		t.Errorf("prescrição encerrada = %+v", e)
	}
	var bruto map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &bruto); err != nil {
		t.Fatal(err)
	}
	if string(bruto["prescricoes"]) != "[]" {
		t.Errorf("prescricoes = %s, esperado lista vazia no parado", bruto["prescricoes"])
	}
}

// O remédio parado sem dose cadastrada também tem as listas vazias, e nunca nulas.
func TestFichaParadaSemPrescricao(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	c.parar(t, id, c.Responsavel, haPouco(time.Hour))
	var f struct {
		SemRegistro json.RawMessage `json:"sem_registro"`
		Parada      struct {
			Prescricoes json.RawMessage `json:"prescricoes"`
		} `json:"parada"`
	}
	w := c.pedir(t, http.MethodGet, c.Responsavel, "/"+id.String(), nil)
	if err := json.Unmarshal(w.Body.Bytes(), &f); err != nil {
		t.Fatal(err)
	}
	if string(f.SemRegistro) != "[]" || string(f.Parada.Prescricoes) != "[]" {
		t.Errorf("ficha = %s, esperado listas vazias", w.Body)
	}
}

// RF-41 no parado, e RF-45 depois do desfazer.
func TestFichaSemRegistro(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	fuso := c.membro(t).Fuso
	hora := func(dia, h int) time.Time { return time.Date(2026, time.March, dia, h, 0, 0, 0, fuso) }
	p := c.prescrever(t, id, time.Date(2026, time.March, 1, 0, 0, 0, 0, time.UTC))
	c.executar(t, `UPDATE prescricoes SET horarios = '{08:00,11:00}', criada_em = $2 WHERE id = $1`, p, hora(1, 6))
	conferir := func(quando string, doses []dose.DoseJSON, esperadas ...time.Time) {
		t.Helper()
		if !slices.EqualFunc(doses, esperadas, func(d dose.DoseJSON, e time.Time) bool {
			return d.PrescricaoID == p && d.RemedioID == id && d.PrevistaPara.Equal(e)
		}) {
			t.Fatalf("%s: sem_registro = %+v, esperado %v", quando, doses, esperadas)
		}
	}
	if f := c.fichaEm(t, id, hora(2, 9)); f.SemRegistro == nil || len(f.SemRegistro) != 0 {
		t.Fatalf("em uso: sem_registro = %#v, esperado lista vazia", f.SemRegistro)
	}

	aberta := c.parar(t, id, c.Responsavel, hora(2, 10))
	conferir("parado", c.fichaEm(t, id, hora(2, 12)).SemRegistro, hora(1, 8), hora(1, 11), hora(2, 8))

	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		return parada.Desfazer(t.Context(), tx, c.membro(t), id, aberta, false, func() time.Time { return hora(2, 12) })
	})
	if err != nil {
		t.Fatal(err)
	}
	f := c.fichaEm(t, id, hora(2, 13))
	conferir("desfeito", f.SemRegistro, hora(2, 11))
	if por := f.SemRegistro[0].ConferirPor; por == nil || *por != dose.PorParada {
		t.Errorf("conferir_por = %v, esperado parada", por)
	}
	if f.Parada != nil || len(f.Prescricoes) != 1 || f.Prescricoes[0].ID != p {
		t.Errorf("ficha desfeita = %+v, esperado em uso com a mesma prescrição", f)
	}
}

func TestFichaDepoisDaVolta(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	c.prescrever(t, id, amanha(t).AddDate(0, 0, -3))
	testebanco.Parada(t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: id, Autor: c.Responsavel, Em: haPouco(2 * time.Hour), VoltouEm: haPouco(time.Hour),
	})
	nova := c.prescrever(t, id, amanha(t))
	w := c.pedir(t, http.MethodGet, c.Responsavel, "/"+id.String(), nil)
	f := lerFicha(t, w, http.StatusOK)
	if len(f.Prescricoes) != 1 || f.Prescricoes[0].ID != nova {
		t.Errorf("prescrições = %+v, esperado só a nova", f.Prescricoes)
	}
	var bruto map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &bruto); err != nil {
		t.Fatal(err)
	}
	if string(bruto["parada"]) != "null" {
		t.Errorf("parada = %s, esperado nula", bruto["parada"])
	}
}

// A contagem também continua aceita, e o parado não abre reposição.
func TestCorrigirNomeDeParado(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	c.prescrever(t, id, amanha(t))
	aberta := c.parar(t, id, c.Responsavel, haPouco(time.Hour))
	c.contar(t, id, "3")
	b := alteracao().com(corpo{"motivo": ausente, "nome": "Nome certo"})
	f := lerFicha(t, c.pedir(t, http.MethodPut, c.Cuidadoras[0], "/"+id.String(), b), http.StatusOK)
	if f.Nome != "Nome certo" || f.Saldo.String() != "3" || f.Parada == nil || f.Parada.ID != aberta {
		t.Errorf("ficha = %+v, esperado o nome novo e a mesma parada", f)
	}
	l, _ := c.listaToda(t)
	if len(l.Itens) != 0 || len(l.Parados) != 1 || l.Parados[0].Nome != "Nome certo" {
		t.Errorf("lista = %+v, esperado só o parado, com o nome novo", l)
	}
	if s := c.situacoes(t, id); len(s) != 0 {
		t.Errorf("reposições = %v, esperado nenhuma", s)
	}
}
