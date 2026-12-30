package dose

import (
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// regraDoEnvio devolve a regra com que o envio é conferido. O celular sem rede segue
// na prescrição antiga, e recusar a dose dela deixaria a equipe dar de novo. Por isso,
// pela fila, a substituída vale como se não tivesse sido trocada, até o último dia que a
// pessoa informou (RF-32). A que uma parada encerrou vale até esse mesmo dia, também na
// hora: a pergunta sobre a parada fica com conferirForaDoLimite (RF-42). A que terminou sem
// parada e sem outra no lugar não tem essa saída.
// Fora desses casos, a encerrada só vale para a dose de dia anterior, que DoDia ainda lista.
func regraDoEnvio(p repository.Prescricao, e Entrada, fuso *time.Location) (agenda.Prescricao, error) {
	regra, err := agenda.DeLinha(p)
	if err != nil {
		return agenda.Prescricao{}, err
	}
	if p.ParadaID != nil || p.SubstituidaPor != nil && e.Origem == Fila {
		regra.Fim, regra.EncerradaEm = p.FimPrevisto, nil
		return regra, nil
	}
	if p.EncerradaEm != nil && (e.PrevistaPara == nil || !diaCivil(*e.PrevistaPara, fuso).Before(diaCivil(*p.EncerradaEm, fuso))) {
		return agenda.Prescricao{}, campoInvalido("prescricao_id")
	}
	return regra, nil
}

// conferirConfirmacoes aceita só a confirmação que o tipo da prescrição pode pedir: a
// só se necessário tem limite, e a com horário tem conferência. A parada pergunta com
// `fora_do_limite` em qualquer tipo.
func conferirConfirmacoes(e Entrada, tipo agenda.Tipo, a alcance) error {
	aceitas := []string{ConferirAntes}
	if tipo == agenda.SeNecessario {
		aceitas = []string{ForaDoLimite}
	} else if a.podePerguntar {
		aceitas = append(aceitas, ForaDoLimite)
	}
	if slices.ContainsFunc(e.Confirmacoes, func(c string) bool { return !slices.Contains(aceitas, c) }) {
		return campoInvalido("confirmacoes")
	}
	return nil
}

// conferirAntes diz se a dose entra sem a conferência que ela pedia. Na hora, ela só
// passa confirmada. Pela fila, a pessoa já deu a dose, e recusar perderia o relato.
func conferirAntes(e Entrada, atual DoseDoDia) (semConferir bool, err error) {
	switch {
	case !atual.conferir || e.Resultado != Dada:
		return false, nil
	case e.Origem == Fila:
		return true, nil
	case slices.Contains(e.Confirmacoes, ConferirAntes):
		return false, nil
	}
	return false, web.Falha(http.StatusConflict, "conferir_antes", "")
}

// avisarConferencia avisa uma vez por relato, já gravado: o da antiga que põe as
// pendentes em conferência, e o que entrou sem ela. Não exclui o autor, que estava sem
// rede e não sabia da troca.
func avisarConferencia(ctx context.Context, tx pgx.Tx, m acesso.Membro, c conferida) error {
	avisar := c.semConferir
	if !avisar && c.temOutra {
		var err error
		if avisar, err = poeEmConferencia(ctx, tx, m, c.Entrada); err != nil {
			return err
		}
	}
	if !avisar {
		return nil
	}
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: m.Paciente, Tipo: push.TipoConferirAntes, Assunto: c.ID.String(), Para: aviso.ResponsaveisEPlantao,
	})
}

// poeEmConferencia lê de volta o relato gravado e aplica a regra de DoDia aos dias
// dele. A hora de gravação é a do banco: a de quem chamou é anterior à espera pela trava.
func poeEmConferencia(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada) (bool, error) {
	dias := []time.Time{diaCivil(e.OcorridoEm, m.Fuso)}
	if e.PrevistaPara != nil {
		if previsto := diaCivil(*e.PrevistaPara, m.Fuso); !previsto.Equal(dias[0]) {
			dias = append(dias, previsto)
		}
	}
	for _, dia := range dias {
		relatos, err := relatosDoDia(ctx, tx, m, dia)
		if err != nil {
			return false, err
		}
		if slices.ContainsFunc(relatos, func(r Relato) bool {
			return r.Registro.ID == e.ID && antigaDepoisDaTroca(r, dia, m.Fuso)
		}) {
			return true, nil
		}
	}
	return false, nil
}
