// Package dose junta as doses previstas com os relatos de dose. O app nunca
// calcula nem sugere dose: quantidade e horário são os da prescrição.
package dose

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// Situações da dose com horário. Dose recusada ou não dada ainda aceita dose
// dada (RF-30).
const (
	Pendente      = "pendente"
	Atrasada      = "atrasada"
	Dada          = "dada"
	Recusada      = "recusada"
	NaoDada       = "nao_dada"
	ConferirAntes = "conferir_antes"
)

// Motivos de uma dose estar em ConferirAntes.
const (
	// PorParada diz que o remédio estava parado no horário da dose (RF-45).
	PorParada = "parada"
	// PorMudanca diz que chegou dose de antes da troca (RF-32) ou dada adiantada (RF-66).
	PorMudanca = "mudanca"
)

// Relato é um registro de dose com o nome de quem gravou, resolveu e anulou.
type Relato = repository.DoseRelatosDoDiaRow

// UltimoLocal é o último local de aplicação do remédio (RF-37).
type UltimoLocal struct {
	Local      string
	OcorridoEm time.Time
}

// DoseDoDia é uma dose com horário. A chave dela é Prescricao mais PrevistaPara.
type DoseDoDia struct {
	Prescricao, Remedio       uuid.UUID
	RemedioNome, Unidade, Via string
	Tipo                      agenda.Tipo
	// Quantidade é nula na dose variável (RF-36).
	Quantidade   *decimal.Decimal
	Orientacao   string
	PrevistaPara time.Time
	Situacao     string
	// ConferirPor é PorParada ou PorMudanca em ConferirAntes, e vazio no resto. Com os
	// dois motivos, vale PorParada.
	ConferirPor string
	UltimoLocal *UltimoLocal
	// Registros são os ids de Relatos, na mesma ordem.
	Registros []uuid.UUID
	// Relatos vão do mais antigo para o mais novo, com os anulados.
	Relatos []Relato
	// conferir diz que dar esta dose pede conferência antes (RF-32 e RF-45). Vale também para a
	// recusada, que segue em Recusada e ainda aceita dose dada (RF-30).
	conferir bool
	// criada é a criação da prescrição: diz se uma parada alcançou a dose.
	criada time.Time
}

// UltimaDose é a última dose dada do remédio, de qualquer dia.
type UltimaDose struct {
	Registro, Autor uuid.UUID
	AutorNome       string
	OcorridoEm      time.Time
}

// DoseSeNecessario é um remédio que se dá só quando precisa.
type DoseSeNecessario struct {
	Prescricao, Remedio           uuid.UUID
	RemedioNome, Unidade, Via     string
	Quantidade                    decimal.Decimal
	Orientacao                    string
	IntervaloMinimoMin, MaximoDia int32
	UltimoLocal                   *UltimoLocal
	UltimaDose                    *UltimaDose
}

// chave identifica uma dose com horário. O instante vai em microssegundos, a
// precisão do banco, porque time.Time compara também o fuso.
type chave struct {
	prescricao uuid.UUID
	prevista   int64
}

func chaveDe(prescricao uuid.UUID, prevista time.Time) chave {
	return chave{prescricao, prevista.UnixMicro()}
}

// DoDia lista em ordem de hora as doses que as prescrições geram no dia e as que
// já têm relato, mesmo de prescrição que parou. A dose sem registro de remédio parado
// fica fora (RF-40). `dia` é uma data civil do paciente. Quem grava dose trava o remédio
// antes de chamar.
func DoDia(ctx context.Context, tx pgx.Tx, m acesso.Membro, dia, agora time.Time) ([]DoseDoDia, error) {
	return listarDia(ctx, tx, m, dia, agora, false)
}

// listarDia é DoDia. Com `comParadas`, a dose que a parada tirou da lista também vem, até
// a hora da parada: é o que a ficha mostra.
func listarDia(ctx context.Context, tx pgx.Tx, m acesso.Membro, dia, agora time.Time, comParadas bool) ([]DoseDoDia, error) {
	q := repository.New(tx)
	// Os relatos vêm antes: assim a prescrição de cada um já existe na outra leitura.
	relatos, err := relatosDoDia(ctx, tx, m, dia)
	if err != nil {
		return nil, err
	}
	porDose, comRelato := agrupar(relatos, dia, m.Fuso)
	linhas, err := q.DosePrescricoesDoDia(ctx, repository.DosePrescricoesDoDiaParams{PacienteID: m.Paciente, Dia: dia, ComRelato: comRelato})
	if err != nil {
		return nil, fmt.Errorf("ler as prescrições do dia: %w", err)
	}
	// As paradas vêm depois: a que entrar no meio da leitura já tira a dose.
	pausas, err := paradasDoDia(ctx, q, m, dia, agora)
	if err != nil {
		return nil, err
	}
	mudou := map[uuid.UUID]bool{}
	for _, r := range relatos {
		if antigaDepoisDaTroca(r, dia, m.Fuso) || pausas.adiantada(r) {
			mudou[*r.Registro.RemedioID] = true
		}
	}

	doses := []DoseDoDia{}
	for _, l := range linhas {
		previstas, err := prever(l.Prescricao, pausas, porDose, dia, m.Fuso, comParadas)
		if err != nil {
			return nil, err
		}
		for _, prevista := range previstas {
			motivo := pausas.motivo(l.Prescricao.RemedioID, prevista, mudou)
			doses = append(doses, montar(l, prevista, porDose[chaveDe(l.Prescricao.ID, prevista)], motivo, agora))
		}
	}
	slices.SortFunc(doses, func(a, b DoseDoDia) int {
		return cmp.Or(a.PrevistaPara.Compare(b.PrevistaPara), cmp.Compare(a.RemedioNome, b.RemedioNome),
			cmp.Compare(a.Prescricao.String(), b.Prescricao.String()))
	})
	remedios := make([]uuid.UUID, 0, len(doses))
	for _, d := range doses {
		remedios = append(remedios, d.Remedio)
	}
	locais, err := ultimosLocais(ctx, q, m.Paciente, remedios)
	if err != nil {
		return nil, err
	}
	for i := range doses {
		doses[i].UltimoLocal = locais[doses[i].Remedio]
	}
	return doses, nil
}

// agrupar junta os relatos por dose do dia e lista as prescrições deles. O relato de
// dose prevista para outro dia fica fora: ele só serve à conferência.
func agrupar(relatos []Relato, dia time.Time, fuso *time.Location) (porDose map[chave][]Relato, prescricoes []uuid.UUID) {
	de, ate := limites(dia, fuso)
	porDose, prescricoes = map[chave][]Relato{}, []uuid.UUID{}
	for _, r := range relatos {
		prevista := r.Registro.PrevistaPara
		if prevista == nil || prevista.Before(de) || !prevista.Before(ate) {
			continue
		}
		k := chaveDe(*r.Registro.PrescricaoID, *prevista)
		porDose[k] = append(porDose[k], r)
		prescricoes = append(prescricoes, k.prescricao)
	}
	return porDose, prescricoes
}

func relatosDoDia(ctx context.Context, tx pgx.Tx, m acesso.Membro, dia time.Time) ([]Relato, error) {
	de, ate := limites(dia, m.Fuso)
	relatos, err := repository.New(tx).DoseRelatosDoDia(ctx, repository.DoseRelatosDoDiaParams{PacienteID: m.Paciente, De: de, Ate: ate, Dia: dia})
	if err != nil {
		return nil, fmt.Errorf("ler os relatos de dose do dia: %w", err)
	}
	return relatos, nil
}

// SeNecessario lista os remédios só se necessário que valem no dia. A última dose
// vem de qualquer dia, então nada aqui depende de `agora`.
func SeNecessario(ctx context.Context, tx pgx.Tx, m acesso.Membro, dia, _ time.Time) ([]DoseSeNecessario, error) {
	q := repository.New(tx)
	_, ate := limites(dia, m.Fuso)
	linhas, err := q.DoseSeNecessarioVigentes(ctx, repository.DoseSeNecessarioVigentesParams{PacienteID: m.Paciente, Dia: dia, Ate: ate})
	if err != nil {
		return nil, fmt.Errorf("ler as prescrições só se necessário: %w", err)
	}
	remedios := make([]uuid.UUID, 0, len(linhas))
	for _, l := range linhas {
		remedios = append(remedios, l.Prescricao.RemedioID)
	}
	ultimas, err := q.DoseUltimas(ctx, repository.DoseUltimasParams{PacienteID: m.Paciente, Remedios: remedios})
	if err != nil {
		return nil, fmt.Errorf("ler a última dose: %w", err)
	}
	porRemedio := map[uuid.UUID]*UltimaDose{}
	for _, u := range ultimas {
		porRemedio[u.RemedioID] = &UltimaDose{Registro: u.ID, Autor: u.AutorID, AutorNome: u.AutorNome, OcorridoEm: u.OcorridoEm}
	}
	locais, err := ultimosLocais(ctx, q, m.Paciente, remedios)
	if err != nil {
		return nil, err
	}
	doses := make([]DoseSeNecessario, 0, len(linhas))
	for _, l := range linhas {
		p := l.Prescricao
		// `prescricoes_campos_do_tipo` garante os três ponteiros neste tipo.
		doses = append(doses, DoseSeNecessario{
			Prescricao: p.ID, Remedio: p.RemedioID, RemedioNome: l.RemedioNome, Unidade: l.Unidade, Via: l.Via,
			Quantidade: *p.Quantidade, Orientacao: p.Orientacao, IntervaloMinimoMin: *p.IntervaloMinimoMin, MaximoDia: *p.MaximoDia,
			UltimoLocal: locais[p.RemedioID], UltimaDose: porRemedio[p.RemedioID],
		})
	}
	return doses, nil
}

// foiDada diz se o relato conta como dose dada. Só a anulação tira a dose: o
// segundo relato em conflito também conta, porque esconder a dose causaria outra.
// A query `DoseUltimas` repete este critério.
func foiDada(r repository.Registro) bool {
	return r.Resultado != nil && *r.Resultado == Dada && r.AnuladoEm == nil
}

// temRegistro diz se a dose tem relato válido, de qualquer resultado.
func temRegistro(relatos []Relato) bool {
	return slices.ContainsFunc(relatos, func(r Relato) bool { return r.Registro.AnuladoEm == nil })
}

// situacao decide a situação de uma dose a partir de todos os relatos dela, do
// mais antigo para o mais novo. Uma dose dada vence qualquer recusa (RF-30).
func situacao(relatos []Relato, prevista time.Time, conferir bool, agora time.Time) string {
	ultimo := ""
	for _, r := range relatos {
		if foiDada(r.Registro) {
			return Dada
		}
		if r.Registro.AnuladoEm == nil {
			ultimo = *r.Registro.Resultado
		}
	}
	switch {
	case ultimo != "":
		return ultimo
	case conferir:
		return ConferirAntes
	case agora.After(prevista):
		return Atrasada
	default:
		return Pendente
	}
}

// antigaDepoisDaTroca acha a dose dada de prescrição que já não vale no dia, e que quem
// trocou não descontou (RF-32). As pendentes do remédio nesse dia pedem conferência. São
// dois casos:
//   - a dose gravada depois de `comecar_agora`. No mesmo instante, a dúvida também pede;
//   - a dose de um dia em que a antiga já não valia, gravada a qualquer hora. A nova
//     prevê a dela nesse dia, e a troca só deixa escolher os horários do primeiro.
func antigaDepoisDaTroca(r Relato, dia time.Time, fuso *time.Location) bool {
	if !foiDada(r.Registro) {
		return false
	}
	ultimo := r.PrescricaoFim
	if troca := r.PrescricaoEncerradaEm; troca != nil {
		if _, ate := limites(dia, fuso); troca.Before(ate) && !r.Registro.GravadoEm.Before(*troca) {
			return true
		}
		if d := diaCivil(*troca, fuso); ultimo == nil || d.Before(*ultimo) {
			ultimo = &d
		}
	}
	diaDaDose := r.Registro.Dia
	if r.Registro.PrevistaPara != nil {
		diaDaDose = diaCivil(*r.Registro.PrevistaPara, fuso)
	}
	return ultimo != nil && dia.After(*ultimo) && diaDaDose.After(*ultimo)
}

// prever lista os horários da prescrição que entram na leitura de listarDia.
func prever(p repository.Prescricao, pausas paradas, porDose map[chave][]Relato, dia time.Time, fuso *time.Location, comParadas bool) ([]time.Time, error) {
	regra, err := agenda.DeLinha(p)
	if err != nil {
		return nil, err
	}
	if comParadas && p.ParadaID != nil {
		regra.EncerradaEm = nil // o corte passa a ser pela hora, em depoisDaParada
	}
	return slices.DeleteFunc(horarios(regra, p.ID, porDose, dia, fuso), func(prevista time.Time) bool {
		if comParadas {
			return depoisDaParada(p, prevista)
		}
		return pausas.tira(p, porDose[chaveDe(p.ID, prevista)])
	}), nil
}

// horarios junta os que a prescrição gera no dia com os que só existem nos
// relatos. Destes, sai o que só tem relato anulado: a prescrição parou, e a dose
// não volta a pendente.
func horarios(p agenda.Prescricao, id uuid.UUID, porDose map[chave][]Relato, dia time.Time, fuso *time.Location) []time.Time {
	todos := agenda.DosesDoDia(p, dia, fuso)
	for k, relatos := range porDose {
		prevista := time.UnixMicro(k.prevista)
		if k.prescricao == id && temRegistro(relatos) && !slices.ContainsFunc(todos, prevista.Equal) {
			todos = append(todos, prevista)
		}
	}
	return todos
}

func montar(l repository.DosePrescricoesDoDiaRow, prevista time.Time, relatos []Relato, conferirPor string, agora time.Time) DoseDoDia {
	p := l.Prescricao
	d := DoseDoDia{
		Prescricao: p.ID, Remedio: p.RemedioID, RemedioNome: l.RemedioNome, Unidade: l.Unidade, Via: l.Via,
		Tipo: agenda.Tipo(p.Tipo), Quantidade: p.Quantidade, Orientacao: p.Orientacao, PrevistaPara: prevista.UTC(),
		Situacao: situacao(relatos, prevista, conferirPor != "", agora), Registros: make([]uuid.UUID, 0, len(relatos)), Relatos: relatos,
		criada: p.CriadaEm,
	}
	for _, r := range relatos {
		d.Registros = append(d.Registros, r.Registro.ID)
	}
	d.conferir = conferirPor != "" && d.Situacao != Dada
	if d.Situacao == ConferirAntes {
		d.ConferirPor = conferirPor
	}
	return d
}

func ultimosLocais(ctx context.Context, q *repository.Queries, paciente uuid.UUID, remedios []uuid.UUID) (map[uuid.UUID]*UltimoLocal, error) {
	linhas, err := q.DoseUltimas(ctx, repository.DoseUltimasParams{PacienteID: paciente, Remedios: remedios, SoComLocal: true})
	if err != nil {
		return nil, fmt.Errorf("ler o último local de aplicação: %w", err)
	}
	locais := make(map[uuid.UUID]*UltimoLocal, len(linhas))
	for _, l := range linhas {
		locais[l.RemedioID] = &UltimoLocal{Local: *l.LocalAplicacao, OcorridoEm: l.OcorridoEm}
	}
	return locais, nil
}

// limites é agenda.Limites, com o nome curto que o pacote usa.
func limites(dia time.Time, fuso *time.Location) (de, ate time.Time) {
	return agenda.Limites(dia, fuso)
}
