package aceite

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/credencial"
)

// cobraEmVigor confere que as prescrições em vigor do remédio são só as dadas.
func (a *ambiente) cobraEmVigor(remedio uuid.UUID, quer ...uuid.UUID) {
	a.t.Helper()
	linhas, err := a.pool.Query(context.Background(),
		`SELECT id FROM prescricoes WHERE remedio_id = $1 AND encerrada_em IS NULL AND parada_id IS NULL`, remedio)
	if err != nil {
		a.t.Fatal(err)
	}
	ids, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		a.t.Fatal(err)
	}
	iguais := len(ids) == len(quer)
	for _, id := range quer {
		iguais = iguais && slices.Contains(ids, id)
	}
	if !iguais {
		a.t.Errorf("prescrições em vigor = %v, quer %v", ids, quer)
	}
}

// cobraParada confere se a parada está aberta. Na fechada, confere também se foi desfeita.
func (a *ambiente) cobraParada(parada uuid.UUID, aberta, desfeita bool) {
	a.t.Helper()
	n := a.conta(`SELECT count(*) FROM paradas WHERE id = $1 AND (voltou_em IS NULL) = $2 AND desfeita = $3`,
		parada, aberta, desfeita)
	if n != 1 {
		a.t.Errorf("a parada não está com aberta = %v e desfeita = %v", aberta, desfeita)
	}
}

// historicoEAvisos conta o que a volta deixaria no histórico e na fila.
func (a *ambiente) historicoEAvisos() [2]int {
	a.t.Helper()
	return [2]int{
		a.conta(`SELECT count(*) FROM alteracoes WHERE paciente_id = $1`, a.f.Paciente),
		a.conta(`SELECT count(*) FROM notificacoes WHERE paciente_id = $1`, a.f.Paciente),
	}
}

// cobraEmUso exige a ficha com `parada` presente e nula.
func (a *ambiente) cobraEmUso(ficha objeto) {
	a.t.Helper()
	if parada, tem := ficha["parada"]; !tem || parada != nil {
		a.t.Errorf("parada da ficha = %v, presente = %v, quer nula", parada, tem)
	}
}

// remedios devolve a lista de remédios do paciente.
func (a *ambiente) remedios(token string) objeto {
	a.t.Helper()
	return a.resposta(a.chamar(token, http.MethodGet, a.caminho("/remedios"), nil), http.StatusOK)
}

// alterarAgora troca a prescrição pela rota, com `comecar_agora`, e devolve o id da nova.
func (a *ambiente) alterarAgora(prescricao uuid.UUID, horario string) uuid.UUID {
	a.t.Helper()
	corpo := novaFixa(horario)
	corpo["motivo"], corpo["comecar_agora"], corpo["horarios_primeiro_dia"] = "Mudou o horário", true, []string{horario}
	a.resposta(a.chamar(a.resp, http.MethodPost, a.caminho("/prescricoes/"+prescricao.String()+"/alterar"), corpo), http.StatusCreated)
	return uuid.MustParse(corpo["id"].(string))
}

// TestRF44Desfazer: em até 24 horas, desfazer devolve a mesma prescrição com os mesmos
// horários. Com 24 horas e um segundo, volta 409 e nada se altera.
func TestRF44Desfazer(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	p := a.prescrever(remedio, "08:00", "20:00")
	parada := a.gravarParada(remedio, time.Now().Add(-24*time.Hour+5*time.Minute))

	ficha := a.resposta(a.desfazer(a.cuidadora, remedio, parada, objeto{}), http.StatusOK)
	a.cobraEmUso(ficha)
	prescricoes := lista(ficha, "prescricoes")
	if len(prescricoes) != 1 || prescricoes[0]["id"] != p.String() ||
		fmt.Sprint(prescricoes[0]["horarios"]) != "[08:00 20:00]" {
		t.Errorf("prescrições da ficha = %v, quer só a de antes, com os mesmos horários", prescricoes)
	}
	a.cobraEmVigor(remedio, p)
	a.cobraParada(parada, false, true)

	vencido := a.novoRemedio("Outro Remédio Fictício")
	a.prescrever(vencido, "08:00")
	parada = a.gravarParada(vencido, time.Now().Add(-24*time.Hour-time.Second))
	antes := a.historicoEAvisos()
	a.erro(a.desfazer(a.resp, vencido, parada, objeto{}), http.StatusConflict, "prazo_encerrado")
	a.cobraEmVigor(vencido)
	a.cobraParada(parada, true, false)
	if depois := a.historicoEAvisos(); depois != antes {
		t.Errorf("histórico e avisos depois do 409 = %v, quer %v", depois, antes)
	}
}

// TestRF46DesfazerComTelaVelha: desfazer a parada que a volta com dose nova já encerrou volta
// 409, e só a dose nova fica em vigor.
func TestRF46DesfazerComTelaVelha(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	a.prescrever(remedio, "08:00")
	parada := a.gravarParada(remedio, a.no(0, 10, 0))
	nova := a.voltaComDose(a.resp, remedio, parada, "20:00")

	a.erro(a.desfazer(a.cuidadora, remedio, parada, objeto{}), http.StatusConflict, "remedio_em_uso")
	a.cobraEmVigor(remedio, nova)
	a.cobraParada(parada, false, false)
}

// TestRF47VoltaComDoseNova: a volta e a dose nova entram juntas. Com dose inválida, o remédio
// continua parado, sem prescrição, histórico nem aviso.
func TestRF47VoltaComDoseNova(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	a.prescrever(remedio, "08:00")
	parada := a.gravarParada(remedio, a.no(0, 10, 0))

	// O servidor só acha o `fim` no passado ao gravar a prescrição, já dentro da transação.
	invalida := novaFixa("20:00")
	invalida["parada"], invalida["fim"] = parada.String(), a.dia(a.no(-1, 0, 0))
	antes := a.historicoEAvisos()
	corpo := a.erro(a.criarPrescricao(a.cuidadora, remedio, invalida), http.StatusUnprocessableEntity, "entrada_invalida")
	if corpo["detalhe"] != "fim" {
		t.Errorf("detalhe = %v, quer fim", corpo["detalhe"])
	}
	a.cobraParada(parada, true, false)
	a.cobraEmVigor(remedio)
	if depois := a.historicoEAvisos(); depois != antes {
		t.Errorf("histórico e avisos depois do 422 = %v, quer %v", depois, antes)
	}

	nova := a.voltaComDose(a.cuidadora, remedio, parada, "20:00")
	a.cobraParada(parada, false, false)
	a.cobraEmVigor(remedio, nova)
	a.cobraEmUso(a.ficha(a.resp, remedio))
}

// TestRF48RecusaSemParada: em remédio parado, prescrição nova, alterada ou devolvida à anterior
// volta 409 sem o id da parada. A correção do cadastro continua aceita.
func TestRF48RecusaSemParada(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	// A troca antes da parada dá uma anterior, para onde a rota de voltar iria.
	atual := a.alterarAgora(a.prescrever(remedio, "08:00"), "20:00")
	parada := a.gravarParada(remedio, time.Now())
	antes := a.conta(`SELECT count(*) FROM prescricoes`)

	alterada := novaFixa("21:00")
	alterada["motivo"], alterada["comecar_agora"] = "Mudou o horário", false
	daPrescricao := "/prescricoes/" + atual.String()
	pedidos := []struct {
		nome, caminho string
		corpo         objeto
	}{
		{"nova", "/remedios/" + remedio.String() + "/prescricoes", novaFixa("20:00")},
		{"alterada", daPrescricao + "/alterar", alterada},
		{"devolvida", daPrescricao + "/voltar", objeto{"id": uuid.NewString(), "motivo": "Foi engano"}},
	}
	for _, p := range pedidos {
		w := a.chamar(a.resp, http.MethodPost, a.caminho(p.caminho), p.corpo)
		var corpo objeto
		if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
			t.Fatal(err)
		}
		if w.Code != http.StatusConflict || corpo["codigo"] != "remedio_parado" {
			t.Errorf("prescrição %s: %d %v, quer 409 remedio_parado", p.nome, w.Code, corpo["codigo"])
		}
	}
	if n := a.conta(`SELECT count(*) FROM prescricoes`); n != antes {
		t.Errorf("prescrições no banco = %d, quer %d", n, antes)
	}
	a.cobraParada(parada, true, false)

	a.resposta(a.chamar(a.resp, http.MethodPut, a.emRemedio(remedio, ""), objeto{
		"motivo": "Correção do cadastro", "nome": "Remédio Fictício Corrigido", "unidade": "comprimido", "via": "oral",
		"rendimento": "60", "validade_aberto_dias": nil, "exige_receita": false, "prazo_aviso_dias": 10, "saldo_minimo_doses": nil,
	}), http.StatusOK)
}

// TestRF49NomeRepetido: com outro remédio de mesmo nome em uso, desfazer e voltar com dose nova
// pedem confirmação. Confirmados, gravam.
func TestRF49NomeRepetido(t *testing.T) {
	preparar := func(t *testing.T) (a *ambiente, remedio, parada, p uuid.UUID) {
		a = novoAmbiente(t)
		remedio = a.novoRemedio(nomeRemedio)
		p = a.prescrever(remedio, "08:00")
		parada = a.gravarParada(remedio, a.no(0, 10, 0))
		a.prescrever(a.novoRemedio(nomeRemedio), "09:00")
		return a, remedio, parada, p
	}
	t.Run("desfazer", func(t *testing.T) {
		a, remedio, parada, p := preparar(t)
		a.erro(a.desfazer(a.resp, remedio, parada, objeto{}), http.StatusConflict, "nome_repetido")
		a.cobraParada(parada, true, false)
		a.cobraEmVigor(remedio)

		a.resposta(a.desfazer(a.resp, remedio, parada, objeto{"confirma_nome": true}), http.StatusOK)
		a.cobraParada(parada, false, true)
		a.cobraEmVigor(remedio, p)
	})
	t.Run("voltar com dose nova", func(t *testing.T) {
		a, remedio, parada, _ := preparar(t)
		corpo := novaFixa("20:00")
		corpo["parada"] = parada.String()
		a.erro(a.criarPrescricao(a.resp, remedio, corpo), http.StatusConflict, "nome_repetido")
		a.cobraParada(parada, true, false)
		a.cobraEmVigor(remedio)

		corpo["confirma_nome"] = true
		a.resposta(a.criarPrescricao(a.resp, remedio, corpo), http.StatusCreated)
		a.cobraParada(parada, false, false)
		a.cobraEmVigor(remedio, uuid.MustParse(corpo["id"].(string)))
	})
}

// TestRF54ExportaEExclui: a exportação traz a parada, e a exclusão dos dados da família não
// deixa nenhuma linha dela, em nenhuma tabela.
func TestRF54ExportaEExclui(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	a.prescrever(remedio, "08:00")
	parada := a.gravarParada(remedio, a.no(0, 10, 0))

	exportado := a.resposta(a.chamar(a.resp, http.MethodGet, a.caminho("/exportacao"), nil), http.StatusOK)
	tabelas, _ := exportado["tabelas"].(objeto)
	paradas := lista(tabelas, "paradas")
	if len(paradas) != 1 || paradas[0]["id"] != parada.String() || paradas[0]["motivo"] != motivo {
		t.Errorf("paradas exportadas = %v, quer a parada com o motivo", paradas)
	}

	hash, err := credencial.GerarHash(senhaFicticia)
	if err != nil {
		t.Fatal(err)
	}
	a.exec(`UPDATE usuarios SET senha_hash = $1 WHERE id = $2`, hash, a.f.Responsavel)
	a.resposta(a.chamar(a.resp, http.MethodPost, a.caminho("/apagar"),
		objeto{"senha": senhaFicticia, "nome": "Pessoa Fictícia"}), http.StatusNoContent)

	linhas, err := a.pool.Query(context.Background(), `SELECT table_name::text FROM information_schema.columns
		WHERE table_schema = 'public' AND column_name = 'paciente_id'`)
	if err != nil {
		t.Fatal(err)
	}
	comPaciente, err := pgx.CollectRows(linhas, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(comPaciente, "paradas") {
		t.Fatalf("tabelas com paciente = %v, sem paradas", comPaciente)
	}
	for _, tabela := range comPaciente {
		sql := `SELECT count(*) FROM ` + pgx.Identifier{tabela}.Sanitize() + ` WHERE paciente_id = $1`
		if n := a.conta(sql, a.f.Paciente); n != 0 {
			t.Errorf("a exclusão deixou %d linhas em %s", n, tabela)
		}
	}
}

// TestRF55AppInstalado: o app instalado vê em `itens` só os remédios em uso. Ele recebe a
// pergunta que já conhece e repete o envio com a confirmação, que grava.
func TestRF55AppInstalado(t *testing.T) {
	a := novoAmbiente(t)
	emUso := a.novoRemedio("Outro Remédio Fictício")
	a.prescrever(emUso, "09:00")
	parado := a.novoRemedio(nomeRemedio)
	p := a.prescrever(parado, "08:00")
	a.gravarParada(parado, a.no(0, 10, 0))

	itens := lista(a.remedios(a.cuidadora), "itens")
	if len(itens) != 1 || itens[0]["id"] != emUso.String() {
		t.Errorf("itens = %v, quer só o remédio em uso", itens)
	}

	envio := objeto{"id": uuid.NewString()}
	a.erro(a.registrar(a.cuidadora, p, a.no(0, 8, 0), a.no(0, 11, 0), "dada", "na_hora", envio),
		http.StatusConflict, "fora_do_limite")
	envio["confirmacoes"] = []string{"fora_do_limite"}
	a.resposta(a.registrar(a.cuidadora, p, a.no(0, 8, 0), a.no(0, 11, 0), "dada", "na_hora", envio), http.StatusCreated)
	a.cobraRelatosEBaixas(parado, 1, 1)
}

// TestRF58TrocaAntesDaParada: a prescrição A é trocada por B, com `comecar_agora`, e o remédio
// para. Nenhuma dose de A ou B aparece. Desfazer devolve só B, e a volta deixa só a dose nova.
func TestRF58TrocaAntesDaParada(t *testing.T) {
	preparar := func(t *testing.T) (a *ambiente, remedio, parada, b uuid.UUID) {
		a = novoAmbiente(t)
		remedio = a.novoRemedio(nomeRemedio)
		b = a.alterarAgora(a.prescrever(remedio, "08:00", "20:00"), "21:00")
		parada = a.gravarParada(remedio, time.Now())
		for _, dia := range []int{-1, 0} {
			if doses := doDoRemedio(a.doses(a.resp, a.dia(a.no(dia, 0, 0))), remedio); len(doses) != 0 {
				t.Errorf("dia %+d: doses do remédio parado = %v, quer nenhuma", dia, doses)
			}
		}
		return a, remedio, parada, b
	}
	t.Run("desfazer", func(t *testing.T) {
		a, remedio, parada, b := preparar(t)
		a.resposta(a.desfazer(a.resp, remedio, parada, objeto{}), http.StatusOK)
		a.cobraEmVigor(remedio, b)
		doses := doDoRemedio(a.doses(a.resp, a.hoje()), remedio)
		if len(doses) != 1 || !comSituacao(doses, a.no(0, 21, 0), "pendente") {
			t.Errorf("doses de hoje = %v, quer só a das 21h, pendente", doses)
		}
	})
	t.Run("voltar com dose nova", func(t *testing.T) {
		a, remedio, parada, _ := preparar(t)
		nova := a.voltaComDose(a.resp, remedio, parada, "22:00")
		a.cobraEmVigor(remedio, nova)
		if doses := doDoRemedio(a.doses(a.resp, a.dia(a.no(-1, 0, 0))), remedio); len(doses) != 0 {
			t.Errorf("doses de ontem depois da volta = %v, quer nenhuma", doses)
		}
		doses := doDoRemedio(a.doses(a.resp, a.hoje()), remedio)
		if len(doses) != 1 || !comSituacao(doses, a.no(0, 22, 0), "pendente") {
			t.Errorf("doses de hoje = %v, quer só a das 22h, pendente", doses)
		}
	})
}

// TestRF61VoltasConcorrentes: duas voltas ao mesmo tempo na mesma parada gravam uma
// prescrição. A outra recebe 409. A disputa se repete para não depender de uma ordem só.
func TestRF61VoltasConcorrentes(t *testing.T) {
	a := novoAmbiente(t)
	for i := range 5 {
		remedio := a.novoRemedio(fmt.Sprintf("Remédio Fictício %d", i))
		a.prescrever(remedio, "08:00")
		parada := a.gravarParada(remedio, a.no(0, 10, 0))
		corpos := [2]objeto{novaFixa("20:00"), novaFixa("21:00")}
		for _, corpo := range corpos {
			corpo["parada"] = parada.String()
		}
		respostas := emParalelo(
			func() *httptest.ResponseRecorder { return a.criarPrescricao(a.resp, remedio, corpos[0]) },
			func() *httptest.ResponseRecorder { return a.criarPrescricao(a.cuidadora, remedio, corpos[1]) },
		)
		ganhou := 0
		if respostas[0].Code != http.StatusCreated {
			ganhou = 1
		}
		a.resposta(respostas[ganhou], http.StatusCreated)
		a.erro(respostas[1-ganhou], http.StatusConflict, "remedio_em_uso")
		a.cobraEmVigor(remedio, uuid.MustParse(corpos[ganhou]["id"].(string)))
		a.cobraParada(parada, false, false)
	}
}

// TestRF62ReenvioDaVolta: repetir a volta com o mesmo id devolve 200 e a prescrição gravada.
// Fica um registro da volta no histórico e um push por pessoa, menos o autor.
func TestRF62ReenvioDaVolta(t *testing.T) {
	a := novoAmbiente(t)
	remedio := a.novoRemedio(nomeRemedio)
	a.prescrever(remedio, "08:00")
	parada := a.gravarParada(remedio, a.no(0, 10, 0))
	corpo := novaFixa("20:00")
	corpo["parada"] = parada.String()

	a.resposta(a.criarPrescricao(a.cuidadora, remedio, corpo), http.StatusCreated)
	antes := a.historicoEAvisos()
	repetida := a.resposta(a.criarPrescricao(a.cuidadora, remedio, corpo), http.StatusOK)
	if repetida["id"] != corpo["id"] {
		t.Errorf("id do reenvio = %v, quer %v", repetida["id"], corpo["id"])
	}
	if depois := a.historicoEAvisos(); depois != antes {
		t.Errorf("histórico e avisos depois do reenvio = %v, quer %v", depois, antes)
	}
	a.cobraEmVigor(remedio, uuid.MustParse(corpo["id"].(string)))

	if n := a.conta(`SELECT count(*) FROM alteracoes WHERE remedio_id = $1 AND motivo = 'voltou a ser usado'`, remedio); n != 1 {
		t.Errorf("voltas no histórico = %d, quer 1", n)
	}
	// O autor é a primeira cuidadora. Restam o responsável e as outras duas.
	pessoas := a.conta(`SELECT count(DISTINCT destinatario_id) FROM notificacoes
		WHERE tipo = 'remedio_voltou' AND destinatario_id <> $1`, a.f.Cuidadoras[0])
	if n := a.avisos("remedio_voltou"); n != 3 || pessoas != 3 {
		t.Errorf("avisos de volta = %d para %d pessoas além do autor, quer 3 para 3", n, pessoas)
	}
	if n := a.avisos("prescricao_alterada"); n != 0 {
		t.Errorf("avisos de prescrição alterada = %d, quer 0", n)
	}
}

// TestRF64EtapaUm: a parada gravada no banco aparece na ficha e na lista. Uma se desfaz dentro
// do prazo, e a outra volta com dose nova.
func TestRF64EtapaUm(t *testing.T) {
	a := novoAmbiente(t)
	nomes := []string{nomeRemedio, "Outro Remédio Fictício"}
	var remedios, prescricoes, paradas [2]uuid.UUID
	for i := range remedios { // a segunda parada é a mais nova
		remedios[i] = a.novoRemedio(nomes[i])
		prescricoes[i] = a.prescrever(remedios[i], "08:00")
		paradas[i] = a.gravarParada(remedios[i], a.no(0, 9+i, 0))
	}
	resumo := func(i int) objeto {
		return objeto{
			"id": paradas[i].String(), "autor": objeto{"id": a.f.Responsavel.String(), "nome": "Responsável Fictício"},
			"parado_em": instante(a.no(0, 9+i, 0)), "motivo": motivo, "desfazer_ate": instante(a.no(1, 9+i, 0)),
		}
	}
	igual := func(onde string, veio any, quer objeto) {
		t.Helper()
		v, errV := json.Marshal(veio)
		q, errQ := json.Marshal(quer)
		if errV != nil || errQ != nil || string(v) != string(q) {
			t.Errorf("%s = %s, quer %s", onde, v, q)
		}
	}

	parados := lista(a.remedios(a.cuidadora), "parados")
	if len(parados) != 2 {
		t.Fatalf("parados = %v, quer os dois remédios", parados)
	}
	for posicao, i := range []int{1, 0} {
		igual("parados", parados[posicao], objeto{"id": remedios[i].String(), "nome": nomes[i], "parada": resumo(i)})
	}
	for i := range remedios {
		ficha := a.ficha(a.cuidadora, remedios[i])
		if em := lista(ficha, "prescricoes"); len(em) != 0 {
			t.Errorf("prescrições da ficha parada = %v, quer nenhuma", em)
		}
		parada, _ := ficha["parada"].(objeto)
		encerradas := lista(parada, "prescricoes")
		if len(encerradas) != 1 || encerradas[0]["id"] != prescricoes[i].String() {
			t.Errorf("prescrições da parada = %v, quer a que ela encerrou", encerradas)
		}
		delete(parada, "prescricoes")
		igual("parada da ficha", parada, resumo(i))
	}

	a.cobraEmUso(a.resposta(a.desfazer(a.resp, remedios[0], paradas[0], objeto{}), http.StatusOK))
	a.cobraEmVigor(remedios[0], prescricoes[0])
	nova := a.voltaComDose(a.resp, remedios[1], paradas[1], "20:00")
	a.cobraEmUso(a.ficha(a.resp, remedios[1]))
	a.cobraEmVigor(remedios[1], nova)

	depois := a.remedios(a.resp)
	if itens, parados := lista(depois, "itens"), lista(depois, "parados"); len(itens) != 2 || len(parados) != 0 {
		t.Errorf("lista depois das voltas: %d em uso e %d parados, quer 2 e 0", len(itens), len(parados))
	}
}
