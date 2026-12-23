// Package push concentra os avisos de push. O texto é fixo por tipo: nenhum
// aviso leva nome de remédio, nome de pessoa ou conteúdo de registro.
package push

// Tipo é a lista fechada de avisos. Cada constante tem um texto em TextoDe.
type Tipo string

const (
	TipoLembreteDose         Tipo = "lembrete_dose"
	TipoDoseAtrasada         Tipo = "dose_atrasada"
	TipoDoseSemRegistro      Tipo = "dose_sem_registro"
	TipoDoseConflito         Tipo = "dose_conflito"
	TipoDoseForaDoLimite     Tipo = "dose_fora_do_limite"
	TipoConferirAntes        Tipo = "conferir_antes"
	TipoReposicaoAberta      Tipo = "reposicao_aberta"
	TipoReposicaoParada      Tipo = "reposicao_parada"
	TipoOcorrenciaImportante Tipo = "ocorrencia_importante"
	TipoPrescricaoAlterada   Tipo = "prescricao_alterada"
	TipoFrascoVencendo       Tipo = "frasco_vencendo"
	TipoResumoDoDia          Tipo = "resumo_do_dia"
)

var tipos = []Tipo{
	TipoLembreteDose,
	TipoDoseAtrasada,
	TipoDoseSemRegistro,
	TipoDoseConflito,
	TipoDoseForaDoLimite,
	TipoConferirAntes,
	TipoReposicaoAberta,
	TipoReposicaoParada,
	TipoOcorrenciaImportante,
	TipoPrescricaoAlterada,
	TipoFrascoVencendo,
	TipoResumoDoDia,
}

var textos = map[Tipo][2]string{
	TipoLembreteDose:         {"Hora da dose", "Confira no app o que falta dar."},
	TipoDoseAtrasada:         {"Dose atrasada", "Há dose sem registro há mais de 15 minutos. Confira no app."},
	TipoDoseSemRegistro:      {"Dose sem registro", "Há dose sem registro há mais de 30 minutos. Confira no app."},
	TipoDoseConflito:         {"Conflito de dose", "Há dois relatos diferentes da mesma dose. Confira no app."},
	TipoDoseForaDoLimite:     {"Dose fora do limite", "Uma dose foi registrada fora do limite. Confira no app."},
	TipoConferirAntes:        {"Conferir antes de dar", "Uma dose veio de um celular sem rede. Confira no app antes de dar a próxima."},
	TipoReposicaoAberta:      {"Reposição aberta", "Há uma reposição em andamento."},
	TipoReposicaoParada:      {"Reposição parada", "Uma reposição está parada há três dias. Confira no app."},
	TipoOcorrenciaImportante: {"Ocorrência importante", "Uma ocorrência importante foi registrada. Confira no app."},
	TipoPrescricaoAlterada:   {"Remédio ou prescrição", "Houve uma alteração. Confira o histórico no app."},
	TipoFrascoVencendo:       {"Frasco vencendo", "Um frasco aberto está perto do vencimento."},
	TipoResumoDoDia:          {"Resumo do dia", "O resumo de hoje está pronto no app."},
}

// Tipos devolve a lista fechada de avisos, na ordem da spec. A cópia impede
// que quem chama altere a lista.
func Tipos() []Tipo {
	return append([]Tipo(nil), tipos...)
}

// TextoDe devolve o título e o corpo fixos do aviso. ok é falso para tipo
// fora da lista.
func TextoDe(tipo Tipo) (titulo, corpo string, ok bool) {
	par, ok := textos[tipo]
	if !ok {
		return "", "", false
	}
	return par[0], par[1], true
}
