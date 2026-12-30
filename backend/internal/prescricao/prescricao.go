// Package prescricao grava a prescrição e a troca dela (RF-19). O app nunca
// calcula nem sugere dose: quantidade e horário são os que a pessoa informou.
package prescricao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/historico"
	"github.com/SRJon/lilica/backend/internal/parada"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const orientacaoMaxima = 2000

// regra tem os campos que o `tipo` decide, iguais na prescrição nova e na troca.
type regra struct {
	Tipo       agenda.Tipo      `json:"tipo"`
	Quantidade *decimal.Decimal `json:"quantidade"`
	Horarios   []string         `json:"horarios"`
	// Ponteiro, porque um `null` na lista viraria 0, que é domingo.
	DiasSemana         []*int16         `json:"dias_semana"`
	IntervaloMinimoMin *int32           `json:"intervalo_minimo_min"`
	MaximoDia          *int32           `json:"maximo_dia"`
	Orientacao         string           `json:"orientacao"`
	ReferenciaDia      *decimal.Decimal `json:"referencia_dia"`
	// Fim é o último dia com dose, em `AAAA-MM-DD`. Nulo é uso contínuo.
	Fim *string `json:"fim"`
}

// validar recusa o campo que falta, o que não pertence ao tipo e o valor inválido.
func (r regra) validar() error {
	fixa, variavel, seNecessario := r.Tipo == agenda.Fixa, r.Tipo == agenda.Variavel, r.Tipo == agenda.SeNecessario
	if !fixa && !variavel && !seNecessario {
		return campoInvalido("tipo")
	}
	campos := []struct {
		nome                              string
		presente, valido, exigido, aceito bool
	}{
		{"quantidade", r.Quantidade != nil, positiva(r.Quantidade), !variavel, !variavel},
		{"horarios", r.Horarios != nil, len(r.Horarios) > 0 && horariosValidos(r.Horarios), !seNecessario, !seNecessario},
		{"dias_semana", r.DiasSemana != nil, diasValidos(r.DiasSemana), false, !seNecessario},
		{"intervalo_minimo_min", r.IntervaloMinimoMin != nil, positivo(r.IntervaloMinimoMin), seNecessario, seNecessario},
		{"maximo_dia", r.MaximoDia != nil, positivo(r.MaximoDia), seNecessario, seNecessario},
		{"orientacao", strings.TrimSpace(r.Orientacao) != "", utf8.RuneCountInString(r.Orientacao) <= orientacaoMaxima, variavel, true},
		{"referencia_dia", r.ReferenciaDia != nil, positiva(r.ReferenciaDia), variavel, variavel},
		{"fim", r.Fim != nil, lerDia(r.Fim) != nil, false, true},
	}
	for _, c := range campos {
		if c.presente && (!c.aceito || !c.valido) || !c.presente && c.exigido {
			return campoInvalido(c.nome)
		}
	}
	return nil
}

func positiva(d *decimal.Decimal) bool { return d != nil && d.IsPositive() }

// lerDia devolve nulo quando o texto falta ou não é uma data.
func lerDia(texto *string) *time.Time {
	if texto == nil {
		return nil
	}
	dia, err := time.Parse(time.DateOnly, *texto)
	if err != nil {
		return nil
	}
	return &dia
}

func positivo(n *int32) bool { return n != nil && *n > 0 }

var formatoHorario = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)

// horariosValidos recusa hora fora de `HH:MM` e hora repetida, que daria dose dupla.
func horariosValidos(horarios []string) bool {
	vistos := map[string]bool{}
	for _, h := range horarios {
		if vistos[h] || !formatoHorario.MatchString(h) {
			return false
		}
		vistos[h] = true
	}
	return true
}

func diasValidos(dias []*int16) bool {
	vistos := map[int16]bool{}
	for _, d := range dias {
		if d == nil || *d < 0 || *d > 6 || vistos[*d] {
			return false
		}
		vistos[*d] = true
	}
	return len(dias) > 0
}

// linha monta a parte da linha que a pessoa informou. Sem dia informado, valem todos.
func (r regra) linha() repository.Prescricao {
	l := repository.Prescricao{
		Tipo: string(r.Tipo), Quantidade: r.Quantidade, Horarios: r.Horarios, DiasSemana: []int16{0, 1, 2, 3, 4, 5, 6},
		IntervaloMinimoMin: r.IntervaloMinimoMin, MaximoDia: r.MaximoDia, Orientacao: r.Orientacao, ReferenciaDia: r.ReferenciaDia,
		Fim: lerDia(r.Fim),
	}
	if l.Horarios == nil {
		l.Horarios = []string{} // a coluna não aceita nulo
	}
	if r.DiasSemana != nil {
		l.DiasSemana = make([]int16, 0, len(r.DiasSemana))
		for _, d := range r.DiasSemana {
			l.DiasSemana = append(l.DiasSemana, *d)
		}
	}
	return l
}

// relogio é lido só depois da trava do remédio. Lido antes, o pedido que esperou
// a trava na virada do dia gravaria a troca no dia errado.
type relogio func() time.Time

// criar abre uma série que vale desde hoje, sem os horários que já passaram.
// Repetir o id devolve a prescrição gravada, com `criada` falso (RF-07 e RF-62).
// Com parada no pedido, a volta e a dose entram juntas (RF-47).
func criar(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio uuid.UUID, e entradaNova, agora relogio) (l repository.PrescricaoLerRow, criada bool, err error) {
	if _, err := estoque.Travar(ctx, tx, m.Paciente, remedio); err != nil {
		return l, false, err
	}
	l, achou, err := procurarRepetida(ctx, tx, m, e.ID, func(p repository.PrescricaoLerRow) bool {
		return p.AnteriorID == nil && p.Prescricao.RemedioID == remedio
	})
	if err != nil || achou {
		return l, false, err
	}
	instante := agora()
	registrar := historico.Gravar
	if e.Parada == nil {
		err = recusarParado(ctx, tx, m.Paciente, remedio)
	} else {
		// A volta tem push próprio, e o cadastro da dose não gera outro.
		registrar = historico.GravarSemAviso
		err = voltarAoUso(ctx, tx, m, remedio, e, instante)
	}
	if err != nil {
		return l, false, err
	}
	nova := e.regra.linha()
	nova.ID, nova.SerieID, nova.RemedioID = e.ID, e.ID, remedio
	nova.Inicio = diaCivil(instante, m.Fuso)
	if e.Tipo != agenda.SeNecessario {
		if nova.HorariosPrimeiroDia, err = porVir(nova, instante, m.Fuso); err != nil {
			return l, false, err
		}
	}
	l, err = gravar(ctx, tx, m, nova, nil, "", instante, registrar)
	return l, err == nil, err
}

// recusarParado volta 409 se o remédio tem parada aberta (RF-48). Chame com ele travado.
func recusarParado(ctx context.Context, tx pgx.Tx, paciente, remedio uuid.UUID) error {
	aberta, err := parada.Aberta(ctx, tx, paciente, remedio)
	if err != nil {
		return err
	}
	if aberta != nil {
		return web.Falha(http.StatusConflict, "remedio_parado", "")
	}
	return nil
}

// voltarAoUso encerra a parada do pedido. Se a dose for recusada depois, a transação
// desfaz a volta.
func voltarAoUso(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio uuid.UUID, e entradaNova, agora time.Time) error {
	p, err := parada.ParaVoltar(ctx, tx, m, remedio, *e.Parada)
	if err != nil {
		return err
	}
	confirmado := e.ConfirmaNome != nil && *e.ConfirmaNome
	return parada.Voltar(ctx, tx, m, parada.Volta{Parada: p, ConfirmaNome: confirmado, Agora: agora})
}

// porVir devolve os horários de hoje que ainda não passaram.
func porVir(l repository.Prescricao, agora time.Time, fuso *time.Location) ([]string, error) {
	p, err := agenda.DeLinha(l)
	if err != nil {
		return nil, err
	}
	ano, mes, dia := l.Inicio.Date()
	horarios := []string{}
	for i, h := range p.Horarios {
		if !time.Date(ano, mes, dia, h.Hora, h.Minuto, 0, 0, fuso).Before(agora) {
			horarios = append(horarios, l.Horarios[i])
		}
	}
	return horarios, nil
}

// procurarRepetida acha a prescrição já gravada com o id do pedido. Se ela é de
// outro autor ou nasceu de outro pedido, volta 409. A de outro paciente não
// aparece aqui: quem recusa é gravar.
func procurarRepetida(ctx context.Context, tx pgx.Tx, m acesso.Membro, id uuid.UUID, mesmoPedido func(repository.PrescricaoLerRow) bool) (l repository.PrescricaoLerRow, achou bool, err error) {
	l, err = ler(ctx, tx, m.Paciente, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return l, false, nil
	}
	if err != nil {
		return l, false, err
	}
	if l.Prescricao.AutorID != m.Usuario || !mesmoPedido(l) {
		return l, false, idEmUso()
	}
	return l, true, nil
}

func ler(ctx context.Context, tx pgx.Tx, paciente, id uuid.UUID) (repository.PrescricaoLerRow, error) {
	l, err := repository.New(tx).PrescricaoLer(ctx, repository.PrescricaoLerParams{PacienteID: paciente, ID: id})
	if err != nil {
		return l, fmt.Errorf("ler a prescrição: %w", err)
	}
	return l, nil
}

// registro é historico.Gravar ou historico.GravarSemAviso.
type registro func(context.Context, pgx.Tx, acesso.Membro, historico.Alteracao) error

// gravar insere a prescrição, grava o histórico e reavalia a reposição. Antiga
// nula é cadastro.
func gravar(ctx context.Context, tx pgx.Tx, m acesso.Membro, nova repository.Prescricao, antiga *repository.PrescricaoLerRow, motivo string, agora time.Time, registrar registro) (repository.PrescricaoLerRow, error) {
	var l repository.PrescricaoLerRow
	if nova.Fim != nil && nova.Fim.Before(nova.Inicio) {
		return l, campoInvalido("fim")
	}
	n, err := repository.New(tx).PrescricaoInserir(ctx, repository.PrescricaoInserirParams{
		ID: nova.ID, PacienteID: m.Paciente, RemedioID: nova.RemedioID, SerieID: nova.SerieID, Tipo: nova.Tipo,
		Quantidade: nova.Quantidade, Horarios: nova.Horarios, HorariosPrimeiroDia: nova.HorariosPrimeiroDia,
		DiasSemana: nova.DiasSemana, Inicio: nova.Inicio, Fim: nova.Fim, IntervaloMinimoMin: nova.IntervaloMinimoMin,
		MaximoDia: nova.MaximoDia, Orientacao: nova.Orientacao, ReferenciaDia: nova.ReferenciaDia,
		AutorID: m.Usuario, CriadaEm: agora,
	})
	if err != nil {
		return l, fmt.Errorf("gravar a prescrição: %w", err)
	}
	if n == 0 {
		return l, idEmUso()
	}
	if l, err = ler(ctx, tx, m.Paciente, nova.ID); err != nil {
		return l, err
	}
	a := historico.Alteracao{
		Remedio: nova.RemedioID, Item: nova.ID, Tipo: historico.TipoPrescricao, Motivo: motivo, Novo: paraContrato(l),
	}
	if antiga != nil {
		a.Item, a.Antigo = antiga.Prescricao.ID, paraContrato(*antiga)
	}
	if err := registrar(ctx, tx, m, a); err != nil {
		return l, err
	}
	return l, reposicao.Avaliar(ctx, tx, m.Paciente, nova.RemedioID, agora)
}

// diaCivil é agenda.Dia, com o nome que o pacote usa.
func diaCivil(instante time.Time, fuso *time.Location) time.Time { return agenda.Dia(instante, fuso) }

func campoInvalido(nome string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", nome)
}

func idEmUso() error { return web.Falha(http.StatusConflict, "id_em_uso", "") }

func naoEncontrada() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
