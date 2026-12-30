// Package remedio cadastra, lista e altera os remédios de um paciente.
package remedio

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/historico"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	nomeMaximo      = 200
	prazoComReceita = 20
	prazoSemReceita = 10
	viaInjetavel    = "injetavel"
	// diasMaximo são dez anos. A previsão percorre o prazo dia a dia com o remédio
	// travado, e um prazo de bilhões de dias prenderia a API.
	diasMaximo = 3650
	// motivoDoNome entra quando só o nome mudou e a pessoa não escreveu motivo (RF-34).
	motivoDoNome = "correção do nome"
)

var (
	unidades = []string{"comprimido", "gota", "ml", "ui"}
	vias     = []string{
		"oral", "sublingual", viaInjetavel, "topica", "ocular",
		"nasal", "otologica", "inalatoria", "retal", "outra",
	}
)

func cadastroDe(r repository.Remedio) cadastro {
	return cadastro{
		ID: r.ID, Nome: r.Nome, Unidade: r.Unidade, Via: r.Via, Rendimento: r.Rendimento,
		ValidadeAbertoDias: r.ValidadeAbertoDias, ExigeReceita: r.ExigeReceita,
		PrazoAvisoDias: r.PrazoAvisoDias, SaldoMinimoDoses: r.SaldoMinimoDoses,
	}
}

// validar confere os campos comuns ao cadastro e à alteração. Prazo ausente
// segue a receita (RF-09).
func (c campos) validar() (cadastro, error) {
	// #lizard forgives -- lista plana, um caso por campo: dividir só espalharia a ordem dos erros.
	switch {
	case c.Nome == nil || strings.TrimSpace(*c.Nome) == "" || utf8.RuneCountInString(*c.Nome) > nomeMaximo:
		return cadastro{}, invalido("nome")
	case c.Unidade == nil || !slices.Contains(unidades, *c.Unidade):
		return cadastro{}, invalido("unidade")
	case c.Via == nil || !slices.Contains(vias, *c.Via):
		return cadastro{}, invalido("via")
	case c.Rendimento == nil || !c.Rendimento.IsPositive():
		return cadastro{}, invalido("rendimento")
	case c.ValidadeAbertoDias.valor != nil && !diasValidos(*c.ValidadeAbertoDias.valor):
		return cadastro{}, invalido("validade_aberto_dias")
	case c.ExigeReceita == nil:
		return cadastro{}, invalido("exige_receita")
	case c.SaldoMinimoDoses.valor != nil && *c.SaldoMinimoDoses.valor < 0:
		return cadastro{}, invalido("saldo_minimo_doses")
	}
	prazo := int32(prazoSemReceita)
	if *c.ExigeReceita {
		prazo = prazoComReceita
	}
	if c.PrazoAvisoDias.informado {
		if c.PrazoAvisoDias.valor == nil || !diasValidos(*c.PrazoAvisoDias.valor) {
			return cadastro{}, invalido("prazo_aviso_dias")
		}
		prazo = *c.PrazoAvisoDias.valor
	}
	return cadastro{
		Nome: *c.Nome, Unidade: *c.Unidade, Via: *c.Via, Rendimento: *c.Rendimento,
		ValidadeAbertoDias: c.ValidadeAbertoDias.valor, ExigeReceita: *c.ExigeReceita,
		PrazoAvisoDias: prazo, SaldoMinimoDoses: c.SaldoMinimoDoses.valor,
	}, nil
}

// validarTroca exige também os campos que o cadastro deixa opcionais: o corpo
// substitui tudo, e um campo esquecido apagaria o valor gravado.
func (c campos) validarTroca() (cadastro, error) {
	switch {
	case !c.ValidadeAbertoDias.informado:
		return cadastro{}, invalido("validade_aberto_dias")
	case !c.PrazoAvisoDias.informado:
		return cadastro{}, invalido("prazo_aviso_dias")
	case !c.SaldoMinimoDoses.informado:
		return cadastro{}, invalido("saldo_minimo_doses")
	}
	return c.validar()
}

func diasValidos(dias int32) bool { return dias > 0 && dias <= diasMaximo }

// cadastrar grava o remédio e o histórico. O mesmo id do mesmo autor devolve o
// gravado, com `criado` falso (RF-07). Não avalia a reposição: sem prescrição,
// o remédio novo não tem consumo.
func cadastrar(ctx context.Context, tx pgx.Tx, m acesso.Membro, c cadastro) (r repository.Remedio, criado bool, err error) {
	q := repository.New(tx)
	r, err = q.RemedioInserir(ctx, repository.RemedioInserirParams{
		ID: c.ID, PacienteID: m.Paciente, Nome: c.Nome, Unidade: c.Unidade, Via: c.Via, Rendimento: c.Rendimento,
		ValidadeAbertoDias: c.ValidadeAbertoDias, ExigeReceita: c.ExigeReceita,
		PrazoAvisoDias: c.PrazoAvisoDias, SaldoMinimoDoses: c.SaldoMinimoDoses,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		r, err = q.RemedioDoAutor(ctx, repository.RemedioDoAutorParams{ID: c.ID, PacienteID: m.Paciente, AutorID: m.Usuario})
		if errors.Is(err, pgx.ErrNoRows) {
			return r, false, web.Falha(http.StatusConflict, "id_em_uso", "")
		}
		if err != nil {
			return r, false, fmt.Errorf("ler o remédio repetido: %w", err)
		}
		return r, false, nil
	}
	if err != nil {
		return r, false, fmt.Errorf("cadastrar o remédio: %w", err)
	}
	return r, true, historico.Gravar(ctx, tx, m, historico.Alteracao{
		Remedio: r.ID, Item: r.ID, Tipo: historico.TipoRemedio, Novo: cadastroDe(r),
	})
}

// alterar troca todos os campos, grava o histórico e reavalia a reposição. O
// erro desfaz a transação de quem chama, inclusive o do motivo vazio. A
// correção só do nome dispensa o motivo (RF-34).
func alterar(ctx context.Context, tx pgx.Tx, m acesso.Membro, id uuid.UUID, c cadastro, motivo string, agora time.Time) (repository.Remedio, error) {
	antigo, err := estoque.Travar(ctx, tx, m.Paciente, id)
	if err != nil {
		return antigo, err
	}
	if strings.TrimSpace(motivo) == "" && soONome(cadastroDe(antigo), c) {
		// A repetição de um envio que gravou e ficou sem resposta não entra em dobro.
		if c.Nome == antigo.Nome {
			return antigo, nil
		}
		motivo = motivoDoNome
	}
	q := repository.New(tx)
	if c.Unidade != antigo.Unidade {
		travada, err := q.RemedioUnidadeEmUso(ctx, repository.RemedioUnidadeEmUsoParams{PacienteID: m.Paciente, RemedioID: id})
		if err != nil {
			return antigo, fmt.Errorf("procurar uso da unidade: %w", err)
		}
		if travada {
			return antigo, web.Falha(http.StatusConflict, "unidade_travada", "")
		}
	}
	novo, err := q.RemedioAlterar(ctx, repository.RemedioAlterarParams{
		ID: id, PacienteID: m.Paciente, Nome: c.Nome, Unidade: c.Unidade, Via: c.Via, Rendimento: c.Rendimento,
		ValidadeAbertoDias: c.ValidadeAbertoDias, ExigeReceita: c.ExigeReceita,
		PrazoAvisoDias: c.PrazoAvisoDias, SaldoMinimoDoses: c.SaldoMinimoDoses,
	})
	if err != nil {
		return novo, fmt.Errorf("alterar o remédio: %w", err)
	}
	err = historico.Gravar(ctx, tx, m, historico.Alteracao{
		Remedio: id, Item: id, Tipo: historico.TipoRemedio, Motivo: motivo,
		Antigo: cadastroDe(antigo), Novo: cadastroDe(novo),
	})
	if err != nil {
		return novo, err
	}
	return novo, reposicao.Avaliar(ctx, tx, m.Paciente, id, agora)
}

// soONome diz se nada além do nome mudou. A comparação de `Rendimento` é pelo
// valor: `30` e `30.0` são o mesmo.
func soONome(antigo, novo cadastro) bool {
	return antigo.Unidade == novo.Unidade && antigo.Via == novo.Via && antigo.Rendimento.Equal(novo.Rendimento) &&
		iguais(antigo.ValidadeAbertoDias, novo.ValidadeAbertoDias) && antigo.ExigeReceita == novo.ExigeReceita &&
		antigo.PrazoAvisoDias == novo.PrazoAvisoDias && iguais(antigo.SaldoMinimoDoses, novo.SaldoMinimoDoses)
}

func iguais(a, b *int32) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// listar traz só os em uso. Põe o menor prazo primeiro e o remédio sem dias restantes no fim. O
// empate segue o nome.
func listar(ctx context.Context, tx pgx.Tx, m acesso.Membro, agora time.Time) ([]item, error) {
	remedios, err := repository.New(tx).RemedioListar(ctx, m.Paciente)
	if err != nil {
		return nil, fmt.Errorf("listar os remédios: %w", err)
	}
	itens := make([]item, 0, len(remedios))
	for _, r := range remedios {
		i, err := estimado(ctx, tx, m, r, agora)
		if err != nil {
			return nil, err
		}
		itens = append(itens, i)
	}
	slices.SortStableFunc(itens, func(a, b item) int {
		switch {
		case a.DiasRestantes == nil && b.DiasRestantes == nil:
			return 0
		case a.DiasRestantes == nil:
			return 1
		case b.DiasRestantes == nil:
			return -1
		}
		return cmp.Compare(*a.DiasRestantes, *b.DiasRestantes)
	})
	return itens, nil
}

// estimado junta o cadastro, o saldo e a mesma previsão que abre a reposição.
func estimado(ctx context.Context, tx pgx.Tx, m acesso.Membro, r repository.Remedio, agora time.Time) (item, error) {
	saldo, err := estoque.Saldo(ctx, tx, r.ID)
	if err != nil {
		return item{}, err
	}
	e, err := reposicao.Estimar(ctx, tx, r, m.Fuso, agora)
	if err != nil {
		return item{}, err
	}
	return item{cadastro: cadastroDe(r), Saldo: saldo, DiasRestantes: e.Dias, DosesRestantes: e.Doses, Baixo: e.Baixo}, nil
}

// ler devolve 404 igual para remédio inexistente e de outro paciente (RF-02).
func ler(ctx context.Context, tx pgx.Tx, m acesso.Membro, id uuid.UUID) (repository.Remedio, error) {
	r, err := repository.New(tx).RemedioLer(ctx, repository.RemedioLerParams{ID: id, PacienteID: m.Paciente})
	if errors.Is(err, pgx.ErrNoRows) {
		return r, naoEncontrado()
	}
	if err != nil {
		return r, fmt.Errorf("ler o remédio: %w", err)
	}
	return r, nil
}

// aConferir lista as doses em conflito aberto e o saldo se todas forem dose a mais.
func aConferir(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio uuid.UUID, saldo decimal.Decimal) ([]doseAConferir, decimal.Decimal, error) {
	linhas, err := repository.New(tx).DosesAConferir(ctx, repository.DosesAConferirParams{PacienteID: m.Paciente, RemedioID: remedio})
	if err != nil {
		return nil, saldo, fmt.Errorf("ler as doses a conferir: %w", err)
	}
	doses := make([]doseAConferir, 0, len(linhas))
	for _, l := range linhas {
		doses = append(doses, doseAConferir{RegistroID: l.ID, PrescricaoID: l.PrescricaoID, PrevistaPara: l.PrevistaPara.UTC()})
		if l.MudaOSaldo {
			saldo = saldo.Sub(l.Quantidade)
		}
	}
	return doses, saldo, nil
}

// montarFicha espera um remédio já conferido como do paciente.
func montarFicha(ctx context.Context, tx pgx.Tx, m acesso.Membro, r repository.Remedio, agora time.Time) (ficha, error) {
	i, err := estimado(ctx, tx, m, r, agora)
	if err != nil {
		return ficha{}, err
	}
	f := ficha{item: i}
	if f.DosesAConferir, f.SaldoSeAMais, err = aConferir(ctx, tx, m, r.ID, i.Saldo); err != nil {
		return ficha{}, err
	}
	if f.Parada, err = lerParada(ctx, tx, m, r.ID); err != nil {
		return ficha{}, err
	}
	if f.SemRegistro, err = dose.SemRegistro(ctx, tx, m, r.ID, agora); err != nil {
		return ficha{}, err
	}
	q := repository.New(tx)

	linhas, err := q.RemedioPrescricoes(ctx, repository.RemedioPrescricoesParams{
		PacienteID: m.Paciente, RemedioID: r.ID, Hoje: agenda.Dia(agora, m.Fuso),
	})
	if err != nil {
		return ficha{}, fmt.Errorf("ler as prescrições da ficha: %w", err)
	}
	f.Prescricoes = make([]prescricao, 0, len(linhas))
	for _, l := range linhas {
		f.Prescricoes = append(f.Prescricoes, prescricaoDe(l))
	}

	e, err := q.RemedioEmbalagemAberta(ctx, repository.RemedioEmbalagemAbertaParams{PacienteID: m.Paciente, RemedioID: r.ID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return ficha{}, fmt.Errorf("ler a embalagem aberta: %w", err)
	}
	if err == nil {
		f.EmbalagemAberta = &embalagem{
			ID: e.EmbalagemAberta.ID, AbertaEm: e.EmbalagemAberta.AbertaEm.UTC(), VenceEm: data(e.EmbalagemAberta.VenceEm),
			Autor: pessoa{ID: e.EmbalagemAberta.AutorID, Nome: e.AutorNome},
		}
	}

	if r.Via != viaInjetavel {
		return f, nil
	}
	local, err := q.RemedioUltimoLocal(ctx, repository.RemedioUltimoLocalParams{PacienteID: m.Paciente, RemedioID: &r.ID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return ficha{}, fmt.Errorf("ler o último local: %w", err)
	}
	if err == nil {
		f.UltimoLocal = &ultimoLocal{LocalAplicacao: local.LocalAplicacao, OcorridoEm: local.OcorridoEm.UTC()}
	}
	return f, nil
}

func invalido(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
