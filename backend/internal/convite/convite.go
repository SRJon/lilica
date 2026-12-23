// Package convite gera e usa os links de entrada e de redefinição de senha.
package convite

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	duracao = 48 * time.Hour

	tipoEntrada     = "entrada"
	tipoRedefinicao = "redefinicao"

	situacaoValido      = "valido"
	situacaoInexistente = "inexistente"
)

type servico struct {
	pool       *pgxpool.Pool
	contas     *conta.Servico
	urlPublica string
}

// link é a única saída do código. O banco guarda só o hash.
type link struct {
	ID       uuid.UUID `json:"id"`
	Link     string    `json:"link"`
	ExpiraEm time.Time `json:"expira_em"`
}

// criar grava o convite. A entrada leva papel, e a redefinição leva destino.
func (s *servico) criar(ctx context.Context, autor acesso.Membro, tipo string, papel *string, destino *uuid.UUID) (link, error) {
	codigo, hash, err := credencial.NovoToken()
	if err != nil {
		return link{}, err
	}
	agora := time.Now().UTC()
	expira := agora.Add(duracao)
	id, err := repository.New(s.pool).ConviteCriar(ctx, repository.ConviteCriarParams{
		PacienteID:       autor.Paciente,
		CodigoHash:       hash,
		Tipo:             tipo,
		Papel:            papel,
		UsuarioDestinoID: destino,
		AutorID:          autor.Usuario,
		CriadoEm:         agora,
		ExpiraEm:         expira,
	})
	if err != nil {
		return link{}, err
	}
	// O navegador não manda o fragmento ao servidor, então o código não cai em log.
	return link{ID: id, Link: strings.TrimRight(s.urlPublica, "/") + "/convite#" + codigo, ExpiraEm: expira}, nil
}

// conferirDestino só libera a redefinição de cuidadora desta equipe que não tem
// vínculo com outra família.
func (s *servico) conferirDestino(ctx context.Context, paciente, usuario uuid.UUID) error {
	destino, err := repository.New(s.pool).ConviteDestino(ctx, repository.ConviteDestinoParams{
		PacienteID: paciente,
		UsuarioID:  usuario,
	})
	if err != nil {
		return err
	}
	if !destino.NaEquipe {
		return naoEncontrado()
	}
	if destino.Protegida {
		return entradaInvalida("usuario")
	}
	return nil
}

// usar gasta o convite numa transação só: qualquer recusa deixa o convite sem
// uso. O token volta vazio na redefinição, que não abre sessão.
func (s *servico) usar(ctx context.Context, uso entradaUso) (token string, err error) {
	hash := credencial.HashDoToken(uso.Codigo)
	err = banco.EmTransacao(ctx, s.pool, func(tx pgx.Tx) error {
		q := repository.New(tx)
		if err := q.ConviteTravarDestino(ctx, hash); err != nil {
			return err
		}
		if err := q.ConviteTravarPaciente(ctx, hash); err != nil {
			return err
		}
		if err := q.ConviteTravar(ctx, hash); err != nil {
			return err
		}
		agora := time.Now()
		convite, err := q.ConviteLer(ctx, repository.ConviteLerParams{CodigoHash: hash, Agora: agora})
		if errors.Is(err, pgx.ErrNoRows) {
			return conviteInvalido()
		}
		if err != nil {
			return err
		}
		if convite.Situacao != situacaoValido {
			return conviteInvalido()
		}
		if convite.Tipo == tipoRedefinicao {
			err = redefinir(ctx, tx, *convite.UsuarioDestinoID, uso)
		} else {
			token, err = s.criarConta(ctx, tx, convite, uso, agora)
		}
		if err != nil {
			return err
		}
		return q.ConviteMarcarUsado(ctx, repository.ConviteMarcarUsadoParams{ID: convite.ID, Agora: agora})
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// criarConta cria a conta, o vínculo e a sessão. Nunca altera conta existente.
func (s *servico) criarConta(ctx context.Context, tx pgx.Tx, convite repository.ConviteLerRow, uso entradaUso, agora time.Time) (string, error) {
	nova, err := uso.contaNova()
	if err != nil {
		return "", err
	}
	senhaHash, err := gerarHash(uso.Senha)
	if err != nil {
		return "", err
	}
	var termo *time.Time
	if nova.aceitoTermo {
		termo = &agora
	}
	q := repository.New(tx)
	usuario, err := q.ConviteCriarUsuario(ctx, repository.ConviteCriarUsuarioParams{
		Nome:          nova.nome,
		Telefone:      nova.telefone,
		SenhaHash:     senhaHash,
		TermoAceitoEm: termo,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", web.Falha(http.StatusConflict, "telefone_ja_cadastrado", "")
	}
	if err != nil {
		return "", err
	}
	err = q.ConviteCriarMembro(ctx, repository.ConviteCriarMembroParams{
		PacienteID: convite.PacienteID,
		UsuarioID:  usuario,
		Papel:      *convite.Papel,
	})
	if err != nil {
		return "", err
	}
	return s.contas.AbrirSessao(ctx, tx, usuario, nova.aparelho)
}

// redefinir altera a senha antes de encerrar as sessões. Na ordem inversa, um
// login em curso com a senha antiga sobreviveria.
func redefinir(ctx context.Context, tx pgx.Tx, destino uuid.UUID, uso entradaUso) error {
	if campo := uso.campoDeConta(); campo != "" {
		return entradaInvalida(campo)
	}
	senhaHash, err := gerarHash(uso.Senha)
	if err != nil {
		return err
	}
	err = repository.New(tx).ConviteTrocarSenha(ctx, repository.ConviteTrocarSenhaParams{ID: destino, SenhaHash: senhaHash})
	if err != nil {
		return err
	}
	return conta.EncerrarSessoes(ctx, tx, destino)
}

func gerarHash(senha string) (string, error) {
	hash, err := credencial.GerarHash(senha)
	for _, recusa := range []error{credencial.ErrSenhaCurta, credencial.ErrSenhaLonga, credencial.ErrSenhaInvalida} {
		if errors.Is(err, recusa) {
			return "", entradaInvalida("senha")
		}
	}
	return hash, err
}

func conviteInvalido() error { return web.Falha(http.StatusGone, "convite_invalido", "") }

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }

func entradaInvalida(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}
