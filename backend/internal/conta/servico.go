// Package conta cuida do login, da sessão e do termo de uso.
package conta

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/repository"
)

const duracaoSessao = 90 * 24 * time.Hour

var errCredencial = errors.New("credencial inválida")

// Servico guarda o que as rotas de conta dividem.
type Servico struct {
	pool         *pgxpool.Pool
	cookieSeguro bool
	origem       *http.CrossOriginProtection
	limite       *limite
	// hashFicticio dá ao telefone sem conta o mesmo custo de uma senha errada.
	hashFicticio string
	confere      func(hash, senha string) bool
	agora        func() time.Time
}

// Novo monta o serviço de conta.
func Novo(pool *pgxpool.Pool, cfg config.Config) *Servico {
	hash, err := credencial.GerarHash(uuid.NewString())
	if err != nil {
		panic("conta: gerar o hash fictício")
	}
	return &Servico{
		pool:         pool,
		cookieSeguro: cfg.CookieSeguro,
		origem:       protecaoDeOrigem(cfg.URLPublica),
		limite:       novoLimite(tetoDeChaves),
		hashFicticio: hash,
		confere:      credencial.Confere,
		agora:        time.Now,
	}
}

// protecaoDeOrigem aceita a mesma origem do pedido e a URL pública. A pública
// cobre o proxy que troca o cabeçalho Host.
func protecaoDeOrigem(urlPublica string) *http.CrossOriginProtection {
	protecao := http.NewCrossOriginProtection()
	if urlPublica == "" {
		return protecao
	}
	endereco, err := url.Parse(urlPublica)
	if err == nil {
		err = protecao.AddTrustedOrigin(endereco.Scheme + "://" + endereco.Host)
	}
	if err != nil {
		slog.Warn("LILICA_URL_PUBLICA não é uma origem válida, só vale a mesma origem")
	}
	return protecao
}

// entrar confere a senha e abre a sessão. Telefone sem conta e senha errada
// voltam o mesmo errCredencial.
func (s *Servico) entrar(ctx context.Context, telefone, senha, aparelho string) (string, error) {
	usuario, err := repository.New(s.pool).ContaPorTelefone(ctx, telefone)
	existe := !errors.Is(err, pgx.ErrNoRows)
	if err != nil && existe {
		return "", err
	}
	hash := usuario.SenhaHash
	if !existe {
		hash = s.hashFicticio
	}
	if certa := s.confere(hash, senha); !certa || !existe {
		return "", errCredencial
	}

	var token string
	err = banco.EmTransacao(ctx, s.pool, func(tx pgx.Tx) error {
		atual, err := repository.New(tx).TravarSenha(ctx, usuario.ID)
		if err != nil {
			return err
		}
		if atual != hash {
			return errCredencial
		}
		token, err = s.AbrirSessao(ctx, tx, usuario.ID, aparelho)
		return err
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// AbrirSessao grava uma sessão de 90 dias e devolve o token. O banco só recebe o hash.
func (s *Servico) AbrirSessao(ctx context.Context, tx pgx.Tx, usuario uuid.UUID, aparelho string) (string, error) {
	token, hash, err := credencial.NovoToken()
	if err != nil {
		return "", err
	}
	agora := s.agora()
	err = repository.New(tx).CriarSessao(ctx, repository.CriarSessaoParams{
		UsuarioID: usuario,
		TokenHash: hash,
		Aparelho:  aparelho,
		CriadaEm:  agora,
		ExpiraEm:  agora.Add(duracaoSessao),
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// EncerrarSessoes revoga todas as sessões da pessoa. Quem troca a senha altera
// a linha de `usuarios` antes, na mesma transação: a trava dessa linha impede
// que um login em curso abra sessão com a senha antiga.
func EncerrarSessoes(ctx context.Context, tx pgx.Tx, usuario uuid.UUID) error {
	return repository.New(tx).RevogarSessoesDoUsuario(ctx, usuario)
}
