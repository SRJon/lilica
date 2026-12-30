package dose

import (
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
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Origens do envio. A fila entrega depois o que ficou sem rede.
const (
	NaHora = "na_hora"
	Fila   = "fila"
)

// ForaDoLimite é uma das confirmações aceitas. A outra é ConferirAntes.
const ForaDoLimite = "fora_do_limite"

const (
	maximoTexto  = 2000
	maximoMotivo = 500
	maximoLocal  = 100
)

// Entrada é o esquema `EnvioDeDose` do contrato. Texto opcional ausente é vazio.
type Entrada struct {
	ID, Prescricao uuid.UUID
	PrevistaPara   *time.Time
	OcorridoEm     time.Time
	// Resultado é Dada, Recusada ou NaoDada.
	Resultado, Origem, Motivo, Local, Texto string
	Quantidade                              *decimal.Decimal
	Confirmacoes                            []string
	// AMaisDe são as doses dadas que a pessoa viu, quando afirma que deu outra além delas.
	AMaisDe []uuid.UUID
}

// Resultado diz o que ficou gravado. Novo é falso no envio repetido.
type Resultado struct {
	Registro    uuid.UUID
	Novo        bool
	ConflitoCom *uuid.UUID
}

// Registrar grava o relato de uma dose. A dose dada baixa o estoque na mesma
// transação (RF-06). O relato que contradiz outro entra em conflito e avisa, sem
// segunda baixa (RF-05), salvo quando a pessoa afirma que deu outra (RF-20). Repetir o envio devolve o que já foi gravado (RF-07).
func Registrar(ctx context.Context, pool *pgxpool.Pool, m acesso.Membro, e Entrada, agora time.Time) (Resultado, error) {
	if m.Fuso == nil {
		return Resultado{}, errors.New("registrar a dose: membro sem fuso")
	}
	// A precisão do banco: sem isto, a hora nova pareceria posterior à igual já gravada.
	e.OcorridoEm = e.OcorridoEm.Truncate(time.Microsecond)
	if err := e.validar(agora); err != nil {
		return Resultado{}, err
	}
	var saida Resultado
	err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) (err error) {
		saida, err = registrar(ctx, tx, m, e, agora)
		return err
	})
	if err != nil {
		return Resultado{}, err
	}
	return saida, nil
}

// registrar segue uma ordem que importa: a trava vem antes de qualquer leitura de
// dose, e o envio repetido volta antes das regras, que podem ter mudado desde então.
func registrar(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, agora time.Time) (Resultado, error) {
	p, remedio, err := travar(ctx, tx, m.Paciente, e.Prescricao)
	if err != nil {
		return Resultado{}, err
	}
	if repetida, achou, err := procurarRepetida(ctx, tx, m, e); err != nil || achou {
		return repetida, err
	}
	regra, err := regraDoEnvio(p, e, m.Fuso)
	if err != nil {
		return Resultado{}, err
	}
	a, err := lerAlcance(ctx, tx, m, e, p, agora)
	if err != nil {
		return Resultado{}, err
	}
	if err := conferirConfirmacoes(e, regra.Tipo, a); err != nil {
		return Resultado{}, err
	}
	c := conferida{Entrada: e, remedio: remedio, temOutra: a.temOutra}
	if c.quantidade, err = conferirPrescricao(e, regra, remedio.Via, m.Fuso); err != nil {
		return Resultado{}, err
	}
	if c.foraDoLimite, err = conferirParada(e, a, m.Fuso); err != nil {
		return Resultado{}, err
	}
	if regra.Tipo == agenda.SeNecessario {
		var fora bool
		fora, err = conferirLimite(ctx, tx, m, e, remedio.ID, regra)
		c.foraDoLimite = c.foraDoLimite || fora
	} else {
		c.relatos, c.semConferir, err = conferirDose(ctx, tx, m, e, agora)
	}
	if err != nil {
		return Resultado{}, err
	}
	return gravar(ctx, tx, m, c, agora)
}

// conferida é o envio que passou pelas regras, com o que elas acharam.
type conferida struct {
	Entrada
	remedio repository.Remedio
	// quantidade é a que baixa do estoque. Só vale na dose dada.
	quantidade decimal.Decimal
	// relatos são os outros da mesma dose. A só se necessário não tem.
	relatos []Relato
	// foraDoLimite marca a dose fora do limite do dia ou dada depois da parada.
	foraDoLimite bool
	// semConferir é a dose que chegou pela fila sem a conferência que pedia.
	semConferir bool
	// temOutra diz que a prescrição do envio já tem outra no lugar, pela troca ou pela volta.
	temOutra bool
}

// gravar insere o relato com o conflito, os avisos e a baixa dele.
func gravar(ctx context.Context, tx pgx.Tx, m acesso.Membro, c conferida, agora time.Time) (Resultado, error) {
	e := c.Entrada
	com := contradita(c.relatos, e)
	if err := inserir(ctx, tx, m, c, com); err != nil {
		return Resultado{}, err
	}
	recusas, err := marcarRecusas(ctx, tx, m, e, c.relatos)
	if err != nil {
		return Resultado{}, err
	}
	aMais := com != nil && afirmaOutra(c.relatos, e.AMaisDe)
	if com != nil && !aMais || recusas {
		if err := avisarConflito(ctx, tx, m, e.ID); err != nil {
			return Resultado{}, err
		}
	}
	if c.foraDoLimite {
		if err := avisarForaDoLimite(ctx, tx, m, e); err != nil {
			return Resultado{}, err
		}
	}
	if err := avisarConferencia(ctx, tx, m, c); err != nil {
		return Resultado{}, err
	}
	if err := baixarSeVale(ctx, tx, m, c, com, aMais, agora); err != nil {
		return Resultado{}, err
	}
	return Resultado{Registro: e.ID, Novo: true, ConflitoCom: com}, nil
}

// baixarSeVale baixa a dose dada que não contradiz outra, e a que a pessoa afirma ter dado a mais.
func baixarSeVale(ctx context.Context, tx pgx.Tx, m acesso.Membro, c conferida, com *uuid.UUID, aMais bool, agora time.Time) error {
	if c.Resultado == Dada && com == nil {
		return baixar(ctx, tx, m, c.Entrada, c.remedio.ID, c.quantidade, agora)
	}
	if !aMais {
		return nil
	}
	// Quem deu a dose sabe que foi outra. A resposta sai na mesma transação do relato.
	relato, err := lerRelato(ctx, tx, m.Paciente, c.ID)
	if err != nil {
		return err
	}
	return aceitarDoseAMais(ctx, tx, m, relato, c.remedio, agora)
}

// afirmaOutra confere se a pessoa viu toda dose dada que ainda vale. Com um relato que ela não
// viu, a dose que ela conta pode ser a dele. Sem nenhum, a afirmação perde a base.
func afirmaOutra(relatos []Relato, vistas []uuid.UUID) bool {
	return len(vistas) > 0 && !slices.ContainsFunc(relatos, func(r Relato) bool {
		return foiDada(r.Registro) && !slices.Contains(vistas, r.Registro.ID)
	})
}

// validar confere o que não depende do banco.
func (e Entrada) validar(agora time.Time) error {
	switch {
	case e.ID == uuid.Nil:
		return campoInvalido("id")
	case e.Prescricao == uuid.Nil:
		return campoInvalido("prescricao_id")
	case !web.HoraDeFato(e.OcorridoEm, agora):
		return campoInvalido("ocorrido_em")
	case !slices.Contains([]string{Dada, Recusada, NaoDada}, e.Resultado):
		return campoInvalido("resultado")
	case !motivoValido(e.Resultado, e.Motivo):
		return campoInvalido("motivo")
	case !textoValido(e.Local, maximoLocal):
		return campoInvalido("local_aplicacao")
	case !textoValido(e.Texto, maximoTexto):
		return campoInvalido("texto")
	case !slices.Contains([]string{NaHora, Fila}, e.Origem):
		return campoInvalido("origem")
	case len(e.AMaisDe) > 0 && !e.podeSerAMais():
		return campoInvalido("a_mais_de")
	}
	for i, c := range e.Confirmacoes {
		if c != ForaDoLimite && c != ConferirAntes || slices.Contains(e.Confirmacoes[:i], c) {
			return campoInvalido("confirmacoes")
		}
	}
	return nil
}

// podeSerAMais: só a dose dada com horário repete outra.
func (e Entrada) podeSerAMais() bool { return e.Resultado == Dada && e.PrevistaPara != nil }

// motivoValido exige o motivo só da dose que não foi dada.
func motivoValido(resultado, motivo string) bool {
	if resultado == Dada {
		return motivo == ""
	}
	return strings.TrimSpace(motivo) != "" && textoValido(motivo, maximoMotivo)
}

// textoValido recusa o caractere nulo, que o PostgreSQL não grava.
func textoValido(texto string, maximo int) bool {
	return utf8.RuneCountInString(texto) <= maximo && !strings.ContainsRune(texto, 0)
}

// travar segura o remédio e só então lê a prescrição que vale: uma troca pode ter
// terminado durante a espera. O remédio da prescrição nunca muda.
func travar(ctx context.Context, tx pgx.Tx, paciente, prescricao uuid.UUID) (p repository.Prescricao, r repository.Remedio, err error) {
	if p, err = lerPrescricao(ctx, tx, paciente, prescricao); err != nil {
		return p, r, err
	}
	if r, err = estoque.Travar(ctx, tx, paciente, p.RemedioID); err != nil {
		return p, r, err
	}
	p, err = lerPrescricao(ctx, tx, paciente, prescricao)
	return p, r, err
}

func lerPrescricao(ctx context.Context, tx pgx.Tx, paciente, id uuid.UUID) (repository.Prescricao, error) {
	l, err := repository.New(tx).PrescricaoLer(ctx, repository.PrescricaoLerParams{PacienteID: paciente, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return repository.Prescricao{}, web.Falha(http.StatusNotFound, "nao_encontrado", "")
	}
	if err != nil {
		return repository.Prescricao{}, fmt.Errorf("ler a prescrição da dose: %w", err)
	}
	return l.Prescricao, nil
}

// procurarRepetida acha o registro já gravado com o id do envio. O id de outra
// pessoa, de outro paciente ou de outra dose volta 409: responder 200 faria o app
// dar por gravada uma dose que não está.
func procurarRepetida(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada) (saida Resultado, achou bool, err error) {
	r, err := repository.New(tx).RegistroPorId(ctx, e.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return saida, false, nil
	}
	if err != nil {
		return saida, false, fmt.Errorf("procurar o envio repetido: %w", err)
	}
	if r.PacienteID != m.Paciente || r.AutorID != m.Usuario || !mesmaDose(r, e) {
		return saida, false, idEmUso()
	}
	return Resultado{Registro: r.ID, ConflitoCom: r.ConflitoCom}, true, nil
}

func mesmaDose(r repository.Registro, e Entrada) bool {
	if r.PrescricaoID == nil || *r.PrescricaoID != e.Prescricao || *r.Resultado != e.Resultado {
		return false
	}
	// A quantidade corrigida com o mesmo id não está gravada (RF-36).
	if r.Quantidade != nil && e.Quantidade != nil && !r.Quantidade.Equal(*e.Quantidade) {
		return false
	}
	if r.PrevistaPara == nil || e.PrevistaPara == nil {
		return r.PrevistaPara == nil && e.PrevistaPara == nil
	}
	return r.PrevistaPara.Equal(*e.PrevistaPara)
}

// conferirDose devolve os relatos que a dose com horário já tem, e se ela entra sem a
// conferência que pedia.
func conferirDose(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, agora time.Time) ([]Relato, bool, error) {
	atual, err := buscarDose(ctx, tx, m, e, agora)
	if err != nil {
		return nil, false, err
	}
	semConferir, err := conferirAntes(e, atual)
	return atual.Relatos, semConferir, err
}

// buscarDose devolve a dose como DoDia a vê. A que não está na lista volta vazia.
func buscarDose(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, agora time.Time) (DoseDoDia, error) {
	doses, err := DoDia(ctx, tx, m, diaCivil(*e.PrevistaPara, m.Fuso), agora)
	if err != nil {
		return DoseDoDia{}, err
	}
	for _, d := range doses {
		if chaveDe(d.Prescricao, d.PrevistaPara) == chaveDe(e.Prescricao, *e.PrevistaPara) {
			return d, nil
		}
	}
	return DoseDoDia{}, nil
}

// contradita devolve a dose dada que o relato novo contradiz: qualquer uma para
// outra dose dada, e só a anterior para a recusa (RF-05 e RF-30). A dose válida vem
// antes da que já está em conflito.
func contradita(relatos []Relato, e Entrada) *uuid.UUID {
	var com *uuid.UUID
	for _, r := range relatos {
		if !foiDada(r.Registro) || e.Resultado != Dada && !e.OcorridoEm.After(r.Registro.OcorridoEm) {
			continue
		}
		if r.Registro.ConflitoCom == nil {
			return &r.Registro.ID
		}
		if com == nil {
			com = &r.Registro.ID
		}
	}
	return com
}

func inserir(ctx context.Context, tx pgx.Tx, m acesso.Membro, c conferida, com *uuid.UUID) error {
	e := c.Entrada
	p := repository.DoseInserirParams{
		ID: e.ID, PacienteID: m.Paciente, AutorID: m.Usuario, OcorridoEm: e.OcorridoEm, Dia: diaCivil(e.OcorridoEm, m.Fuso),
		Texto: e.Texto, Motivo: e.Motivo, RemedioID: &c.remedio.ID, PrescricaoID: &e.Prescricao, PrevistaPara: e.PrevistaPara,
		Resultado: &e.Resultado, ForaDoLimite: c.foraDoLimite, ConflitoCom: com,
	}
	if e.Resultado == Dada {
		p.Quantidade = &c.quantidade
	}
	if e.Local != "" {
		p.LocalAplicacao = &e.Local
	}
	n, err := repository.New(tx).DoseInserir(ctx, p)
	if err != nil {
		return fmt.Errorf("gravar a dose: %w", err)
	}
	if n == 0 {
		// Só um envio fora desta trava gravaria o id depois de procurarRepetida.
		return idEmUso()
	}
	return nil
}

// marcarRecusas põe em conflito com a dose nova as recusas de hora posterior que
// chegaram antes dela. Vale a hora do fato, e não a ordem de chegada (RF-05).
func marcarRecusas(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, relatos []Relato) (achou bool, err error) {
	if e.Resultado != Dada {
		return false, nil
	}
	var recusas []uuid.UUID
	for _, r := range relatos {
		if r.Registro.AnuladoEm == nil && !foiDada(r.Registro) && r.Registro.OcorridoEm.After(e.OcorridoEm) {
			recusas = append(recusas, r.Registro.ID)
		}
	}
	if len(recusas) == 0 {
		return false, nil
	}
	err = repository.New(tx).DoseMarcarConflito(ctx, repository.DoseMarcarConflitoParams{
		Dose: e.ID, PacienteID: m.Paciente, Relatos: recusas,
	})
	if err != nil {
		return false, fmt.Errorf("marcar a recusa em conflito: %w", err)
	}
	return true, nil
}

// avisarConflito não exclui o autor: quem enviou pela fila não sabia do outro relato.
func avisarConflito(ctx context.Context, tx pgx.Tx, m acesso.Membro, registro uuid.UUID) error {
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: m.Paciente, Tipo: push.TipoDoseConflito, Assunto: registro.String(), Para: aviso.ResponsaveisEPlantao,
	})
}

func baixar(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, remedio uuid.UUID, quantidade decimal.Decimal, agora time.Time) error {
	err := estoque.Mover(ctx, tx, estoque.Movimento{
		ID: uuid.New(), Paciente: m.Paciente, Remedio: remedio, Quantidade: quantidade.Neg(),
		Motivo: estoque.Dose, Registro: &e.ID, OcorridoEm: e.OcorridoEm, Autor: m.Usuario,
	})
	if err != nil {
		return err
	}
	return reposicao.Avaliar(ctx, tx, m.Paciente, remedio, agora)
}

// diaCivil é agenda.Dia, com o nome que o pacote usa.
func diaCivil(instante time.Time, fuso *time.Location) time.Time { return agenda.Dia(instante, fuso) }

func campoInvalido(nome string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", nome)
}

func idEmUso() error { return web.Falha(http.StatusConflict, "id_em_uso", "") }
