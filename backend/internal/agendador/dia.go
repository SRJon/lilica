package agendador

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
)

const (
	// horaDaManha é quando saem os avisos sem hora própria: a família está
	// acordada, e a farmácia, aberta. Quem volta de uma parada compensa até a
	// meia-noite.
	horaDaManha = "10:00"
	// diasDoFrasco é a antecedência do RF-38. O frasco vencido há até o mesmo
	// tempo ainda avisa: o servidor ou o aparelho pode ter ficado parado.
	diasDoFrasco = 3
	// reposicaoParada conta da hora em que a situação começou (RF-09).
	reposicaoParada = 3 * 24 * time.Hour
	// prazoDoRemedio limita a espera por quem está com o remédio travado.
	prazoDoRemedio = 3 * time.Second
)

// noFuso devolve a data e a hora `HH:MM` do paciente. Horas nesse formato se
// comparam como texto.
func (p paciente) noFuso(agora time.Time) (hoje time.Time, hora string, err error) {
	fuso, err := time.LoadLocation(p.fuso)
	if err != nil {
		return time.Time{}, "", fmt.Errorf("ler o fuso do paciente: %w", err)
	}
	return diaCivil(agora, fuso), agora.In(fuso).Format("15:04"), nil
}

// avaliar refaz a reposição de cada remédio uma vez por dia (RF-09), porque o
// prazo também chega sem movimento. Cada remédio tem a própria transação: a trava
// dele dura pouco, e a falha de um não desfaz os outros. O que falhou tenta de
// novo no próximo passo. As falhas já vão para o log.
func (a *Agendador) avaliar(ctx context.Context, p paciente, agora time.Time) []error {
	hoje, hora, err := p.noFuso(agora)
	if err != nil {
		return []error{falhaDoPaciente(ctx, "avaliacao", p, err)}
	}
	if hora < horaDaManha {
		return nil
	}
	prazo, cancelar := context.WithTimeout(ctx, prazoDaRotina)
	defer cancelar()
	remedios, err := repository.New(a.pool).AgendadorDiaRemedios(prazo, p.id)
	if err != nil {
		if ctx.Err() != nil {
			return nil // parar não é falha do paciente
		}
		return []error{falhaDoPaciente(ctx, "avaliacao", p, err)}
	}
	var falhas []error
	for _, remedio := range remedios {
		if a.avaliados[remedio].Equal(hoje) {
			continue
		}
		err := a.emTransacao(prazo, prazoDoRemedio, func(ctx context.Context, tx pgx.Tx) error {
			return reposicao.Avaliar(ctx, tx, p.id, remedio, agora)
		})
		if ctx.Err() != nil {
			return falhas
		}
		if err != nil {
			falhas = append(falhas, falhaDoPaciente(ctx, "avaliacao", p, err))
			if prazo.Err() != nil {
				return falhas
			}
			continue
		}
		a.avaliados[remedio] = hoje
	}
	return falhas
}

// avisarResumo avisa que o resumo está pronto, da hora configurada até o fim do
// dia. A data no Assunto dá um aviso por dia, mesmo se a hora mudar.
func avisarResumo(ctx context.Context, tx pgx.Tx, p paciente, agora time.Time) error {
	hoje, hora, err := p.noFuso(agora)
	if err != nil {
		return err
	}
	marcada, err := repository.New(tx).AgendadorDiaHoraResumo(ctx, p.id)
	if err != nil {
		return fmt.Errorf("ler a hora do resumo: %w", err)
	}
	if hora < marcada {
		return nil
	}
	return avisarResponsaveis(ctx, tx, p, push.TipoResumoDoDia, hoje.Format(time.DateOnly))
}

// avisarReposicoes avisa uma vez por situação parada. Espera a hora da avaliação,
// que antes dispensa a reposição do remédio que saiu de uso.
func avisarReposicoes(ctx context.Context, tx pgx.Tx, p paciente, agora time.Time) error {
	_, hora, err := p.noFuso(agora)
	if err != nil || hora < horaDaManha {
		return err
	}
	paradas, err := repository.New(tx).AgendadorDiaReposicoesParadas(ctx, repository.AgendadorDiaReposicoesParadasParams{
		PacienteID: p.id, Ate: agora.Add(-reposicaoParada),
	})
	if err != nil {
		return fmt.Errorf("listar as reposições paradas: %w", err)
	}
	for _, r := range paradas {
		if err := avisarResponsaveis(ctx, tx, p, push.TipoReposicaoParada, r.ID.String()+":"+r.Situacao); err != nil {
			return err
		}
	}
	return nil
}

// avisarFrascos avisa uma vez por frasco, na manhã do terceiro dia antes do
// vencimento. O que já tem menos de três dias avisa na hora, como o de validade
// curta logo depois da abertura.
func avisarFrascos(ctx context.Context, tx pgx.Tx, p paciente, agora time.Time) error {
	hoje, hora, err := p.noFuso(agora)
	if err != nil {
		return err
	}
	ate := hoje.AddDate(0, 0, diasDoFrasco)
	if hora < horaDaManha {
		ate = ate.AddDate(0, 0, -1)
	}
	frascos, err := repository.New(tx).AgendadorDiaFrascosVencendo(ctx, repository.AgendadorDiaFrascosVencendoParams{
		PacienteID: p.id, De: hoje.AddDate(0, 0, -diasDoFrasco), Ate: ate, Hoje: hoje,
	})
	if err != nil {
		return fmt.Errorf("listar os frascos vencendo: %w", err)
	}
	for _, id := range frascos {
		if err := avisarResponsaveis(ctx, tx, p, push.TipoFrascoVencendo, id.String()); err != nil {
			return err
		}
	}
	return nil
}

func avisarResponsaveis(ctx context.Context, tx pgx.Tx, p paciente, tipo push.Tipo, assunto string) error {
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{Paciente: p.id, Tipo: tipo, Assunto: assunto, Para: aviso.Responsaveis})
}
