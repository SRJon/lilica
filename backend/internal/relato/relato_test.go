package relato

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/repository"
)

func ref[T any](v T) *T { return &v }

func id(n byte) uuid.UUID { return uuid.UUID{15: n} }

// TestMontar compara o JSON inteiro, com a ordem dos campos e os nulos do contrato.
func TestMontar(t *testing.T) {
	// A hora vem do banco com o fuso da sessão, e o contrato pede UTC.
	saoPaulo := time.FixedZone("paciente", -3*60*60)
	oito := time.Date(2026, time.March, 2, 8, 0, 0, 0, saoPaulo)
	base := repository.Registro{
		ID: id(1), AutorID: id(2), OcorridoEm: oito, GravadoEm: oito.Add(time.Minute),
		Dia: time.Date(2026, time.March, 2, 0, 0, 0, 0, time.UTC), Dados: json.RawMessage(`{}`),
	}
	refeicao := base
	refeicao.Tipo, refeicao.Dados = "refeicao", json.RawMessage(`{"comeu":"tudo"}`)
	refeicao.Texto, refeicao.Importante = "Comeu bem", true

	dada := base
	dada.Tipo, dada.PrescricaoID, dada.RemedioID, dada.PrevistaPara = "dose", ref(id(3)), ref(id(4)), &oito
	dada.Resultado, dada.Quantidade, dada.LocalAplicacao = ref("dada"), ref(decimal.RequireFromString("0.5")), ref("Braço")
	dada.ForaDoLimite = true

	recusada := base
	recusada.Tipo, recusada.PrescricaoID, recusada.RemedioID = "dose", ref(id(3)), ref(id(4))
	recusada.Resultado, recusada.Motivo = ref("recusada"), "Enjoo"

	aberto := dada
	aberto.ConflitoCom = ref(id(5))
	resolvido := aberto
	resolvido.ConflitoResolucao, resolvido.ConflitoResolvidoPor = ref("dose_a_mais"), ref(id(6))
	resolvido.ConflitoResolvidoEm = ref(oito.Add(time.Hour))

	anulada := refeicao
	anulada.AnuladoPor, anulada.AnuladoEm, anulada.AnuladoMotivo = ref(id(7)), ref(oito.Add(2*time.Hour)), ref("Engano")

	comum := Nomes{Autor: "Ana"}
	daDose := Nomes{Autor: "Ana", Remedio: ref("Remédio fictício"), Unidade: ref("ui")}
	comResolvido, comAnulado, divergente := daDose, comum, comum
	comResolvido.ResolvidoPor, comAnulado.AnuladoPor, divergente.Divergente = ref("Bia"), ref("Caio"), true

	const (
		autor     = `"autor":{"id":"00000000-0000-0000-0000-000000000002","nome":"Ana"}`
		horas     = `"ocorrido_em":"2026-03-02T11:00:00Z","gravado_em":"2026-03-02T11:01:00Z","dia":"2026-03-02"`
		inicio    = `{"id":"00000000-0000-0000-0000-000000000001",`
		almoco    = inicio + `"tipo":"refeicao",` + autor + `,` + horas + `,"dados":{"comeu":"tudo"},"dose":null,"texto":"Comeu bem","importante":true,`
		remedio   = `"prescricao_id":"00000000-0000-0000-0000-000000000003","remedio_id":"00000000-0000-0000-0000-000000000004","remedio_nome":"Remédio fictício","unidade":"ui",`
		dose      = inicio + `"tipo":"dose",` + autor + `,` + horas + `,"dados":null,"dose":{` + remedio
		injetada  = dose + `"prevista_para":"2026-03-02T11:00:00Z","resultado":"dada","quantidade":"0.5","motivo":"","local_aplicacao":"Braço"},"texto":"","importante":false,"divergente":false,"fora_do_limite":true,`
		emAberto  = `"conflito":{"com":"00000000-0000-0000-0000-000000000005","resolucao":null,"resolvido_por":null,"resolvido_em":null},"anulacao":null}`
		encerrado = `"conflito":{"com":"00000000-0000-0000-0000-000000000005","resolucao":"dose_a_mais","resolvido_por":{"id":"00000000-0000-0000-0000-000000000006","nome":"Bia"},"resolvido_em":"2026-03-02T12:00:00Z"},"anulacao":null}`
	)
	casos := map[string]struct {
		registro repository.Registro
		nomes    Nomes
		quer     string
	}{
		"comum":      {refeicao, comum, almoco + `"divergente":false,"fora_do_limite":false,"conflito":null,"anulacao":null}`},
		"divergente": {refeicao, divergente, almoco + `"divergente":true,"fora_do_limite":false,"conflito":null,"anulacao":null}`},
		"anulada": {anulada, comAnulado, almoco + `"divergente":false,"fora_do_limite":false,"conflito":null,` +
			`"anulacao":{"autor":{"id":"00000000-0000-0000-0000-000000000007","nome":"Caio"},"anulado_em":"2026-03-02T13:00:00Z","motivo":"Engano"}}`},
		"dose dada": {dada, daDose, injetada + `"conflito":null,"anulacao":null}`},
		"dose recusada": {recusada, daDose, dose + `"prevista_para":null,"resultado":"recusada","quantidade":null,"motivo":"Enjoo","local_aplicacao":null},` +
			`"texto":"","importante":false,"divergente":false,"fora_do_limite":false,"conflito":null,"anulacao":null}`},
		"conflito aberto":    {aberto, daDose, injetada + emAberto},
		"conflito resolvido": {resolvido, comResolvido, injetada + encerrado},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			saiu, err := json.Marshal(Montar(caso.registro, caso.nomes))
			if err != nil {
				t.Fatal(err)
			}
			if string(saiu) != caso.quer {
				t.Errorf("saiu %s\nquer %s", saiu, caso.quer)
			}
		})
	}
}
