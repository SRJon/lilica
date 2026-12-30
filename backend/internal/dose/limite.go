package dose

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// adiantamentoMaximo aceita a dose adiantada na virada do dia. Marcar hoje a dose
// de outro dia a esconderia quando o dia chegasse.
const adiantamentoMaximo = 12 * time.Hour

// casasDaQuantidade e maiorQuantidade seguem o `numeric(12,3)` do banco.
const casasDaQuantidade = 3

var maiorQuantidade = decimal.RequireFromString("999999999.999")

// conferirPrescricao confere o envio com a prescrição e devolve a quantidade que baixa.
func conferirPrescricao(e Entrada, p agenda.Prescricao, via string, fuso *time.Location) (decimal.Decimal, error) {
	if err := conferirHora(e, p, fuso); err != nil {
		return decimal.Zero, err
	}
	if via == "injetavel" && e.Resultado == Dada && strings.TrimSpace(e.Local) == "" {
		return decimal.Zero, campoInvalido("local_aplicacao")
	}
	return conferirQuantidade(e, p)
}

// conferirHora exige um horário que a prescrição previa. O horário nulo escaparia do
// índice que impede a baixa dupla, então só a dose só se necessário fica sem ele. Nesta,
// a prescrição precisa valer no dia do fato.
func conferirHora(e Entrada, p agenda.Prescricao, fuso *time.Location) error {
	if p.Tipo == agenda.SeNecessario {
		dia := diaCivil(e.OcorridoEm, fuso)
		switch {
		case e.PrevistaPara != nil:
			return campoInvalido("prevista_para")
		case dia.Before(p.Inicio), p.Fim != nil && dia.After(*p.Fim):
			return campoInvalido("ocorrido_em")
		}
		return nil
	}
	if e.PrevistaPara == nil || !agenda.DoseExiste(p, *e.PrevistaPara, fuso) ||
		e.PrevistaPara.Sub(e.OcorridoEm) > adiantamentoMaximo {
		return campoInvalido("prevista_para")
	}
	return nil
}

// conferirQuantidade exige a quantidade aplicada na dose variável dada, sem sugerir
// valor (RF-36). Nas outras, só vale a da prescrição.
func conferirQuantidade(e Entrada, p agenda.Prescricao) (decimal.Decimal, error) {
	valida := e.Quantidade == nil || e.Quantidade.Equal(p.Quantidade)
	quantidade := p.Quantidade
	if p.Tipo == agenda.Variavel {
		valida = e.Quantidade == nil
		if e.Resultado == Dada {
			valida = quantidadeValida(e.Quantidade)
		}
		if valida && e.Quantidade != nil {
			quantidade = *e.Quantidade
		}
	}
	if !valida {
		return decimal.Zero, campoInvalido("quantidade")
	}
	return quantidade, nil
}

// quantidadeValida recusa o que o banco arredondaria em silêncio.
func quantidadeValida(q *decimal.Decimal) bool {
	return q != nil && q.IsPositive() && !q.GreaterThan(maiorQuantidade) && q.Equal(q.Truncate(casasDaQuantidade))
}

// conferirForaDoLimite diz se a dose foi dada com o remédio parado, ou se a só se
// necessário fere o intervalo ou o máximo do dia. Na hora, ela só passa confirmada (RF-22 e
// RF-43). A confirmação é uma só, então a pergunta traz todos os fatos que ela libera. Pela
// fila, o fato já ocorreu, e recusar esconderia a dose (RF-31 e RF-42). A recusada e a não
// dada não têm o que perguntar.
func conferirForaDoLimite(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, a alcance, remedio uuid.UUID, p agenda.Prescricao, agora time.Time) (fora bool, err error) {
	if e.Resultado != Dada {
		return false, nil
	}
	frases := []string{}
	if a.parada != nil {
		frases = append(frases, fraseDaParada(*a.parada, agora, m.Fuso))
	}
	if p.Tipo == agenda.SeNecessario {
		ultima, err := limiteFerido(ctx, tx, m, e, remedio, p)
		if err != nil {
			return false, err
		}
		if ultima != nil {
			frases = append(frases, fraseDaUltima(*ultima, m.Fuso))
		}
	}
	if len(frases) == 0 {
		return false, nil
	}
	if e.Origem != Fila && !slices.Contains(e.Confirmacoes, ForaDoLimite) {
		return false, web.Falha(http.StatusConflict, "fora_do_limite", strings.Join(frases, " "))
	}
	return true, nil
}

// limiteFerido devolve a última dose dada quando a nova fere o intervalo ou o máximo do
// dia, ou nulo. Quem chama já travou o remédio: a segunda de duas doses simultâneas vê a
// primeira.
func limiteFerido(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, remedio uuid.UUID, p agenda.Prescricao) (*repository.DoseDadasDesdeRow, error) {
	// O dia inteiro e o intervalo antes dele: a dose da noite anterior também conta.
	desde, _ := limites(diaCivil(e.OcorridoEm, m.Fuso), m.Fuso)
	if antes := e.OcorridoEm.Add(-p.IntervaloMinimo); antes.Before(desde) {
		desde = antes
	}
	linhas, err := repository.New(tx).DoseDadasDesde(ctx, repository.DoseDadasDesdeParams{
		PacienteID: m.Paciente, RemedioID: remedio, Desde: desde,
	})
	if err != nil {
		return nil, fmt.Errorf("ler as doses dadas para o limite: %w", err)
	}
	dadas := make([]time.Time, 0, len(linhas))
	for _, l := range linhas {
		dadas = append(dadas, l.OcorridoEm)
	}
	if !agenda.ForaDoLimite(p, dadas, e.OcorridoEm, m.Fuso) {
		return nil, nil
	}
	// Fora do limite há sempre uma dose dada, e a primeira linha é a última dose.
	return &linhas[0], nil
}

var meses = [...]string{
	"janeiro", "fevereiro", "março", "abril", "maio", "junho",
	"julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
}

// fraseDaParada leva nome e hora, como fraseDaUltima, e vai só na resposta. O dia só entra
// quando a parada não foi hoje.
func fraseDaParada(d repository.ParadasDoPeriodoRow, agora time.Time, fuso *time.Location) string {
	quando := d.Parada.ParadoEm.In(fuso)
	dia := ""
	if !diaCivil(quando, fuso).Equal(diaCivil(agora, fuso)) {
		dia = fmt.Sprintf("em %d de %s, ", quando.Day(), meses[quando.Month()-1])
	}
	return fmt.Sprintf("Este remédio parou de ser usado %sàs %dh%02d, por %s.", dia, quando.Hour(), quando.Minute(), d.AutorNome)
}

// fraseDaUltima leva nome e hora. Vai só na resposta, nunca no log.
func fraseDaUltima(l repository.DoseDadasDesdeRow, fuso *time.Location) string {
	quando := l.OcorridoEm.In(fuso)
	return fmt.Sprintf("Última dose em %s às %dh%02d, por %s.", quando.Format("02/01"), quando.Hour(), quando.Minute(), l.AutorNome)
}

// avisarForaDoLimite não exclui o autor, que pode ser o único responsável. Pela fila,
// quem está de plantão também precisa saber da dose que chegou depois (RF-31).
func avisarForaDoLimite(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada) error {
	para := aviso.Responsaveis
	if e.Origem == Fila {
		para = aviso.ResponsaveisEPlantao
	}
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: m.Paciente, Tipo: push.TipoDoseForaDoLimite, Assunto: e.ID.String(), Para: para,
	})
}
