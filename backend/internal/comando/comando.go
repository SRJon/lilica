// Package comando traz os comandos do servidor: criar a primeira conta e
// redefinir a senha. A senha vem da entrada padrão, nunca de argumento, para
// não cair no histórico do shell. Nenhum erro nem saída mostra a senha.
package comando

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// limiteDaEntrada cabe a maior senha aceita, com 4 bytes por caractere e a quebra
// de linha. Quem recusa a senha longa é o credencial.
const limiteDaEntrada = 4*credencial.SenhaMaxima + 2

var (
	ErrTelefoneJaCadastrado = errors.New("telefone já cadastrado")
	ErrContaInexistente     = errors.New("nenhuma conta com este telefone")
)

// CriarResponsavel cria o paciente e a primeira conta, que entra como responsável.
// Argumentos: --telefone, --nome e --paciente, todos obrigatórios.
func CriarResponsavel(ctx context.Context, pool *pgxpool.Pool, entrada io.Reader, args []string) error {
	v, err := lerArgs(args, "telefone", "nome", "paciente")
	if err != nil {
		return err
	}
	telefone, err := credencial.NormalizarTelefone(v["telefone"])
	if err != nil {
		return err
	}
	senha, err := lerSenha(entrada)
	if err != nil {
		return err
	}
	hash, err := credencial.GerarHash(senha)
	if err != nil {
		return err
	}
	return banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		q := repository.New(tx)
		usuario, err := q.ComandoCriarUsuario(ctx, repository.ComandoCriarUsuarioParams{
			Nome:      v["nome"],
			Telefone:  telefone,
			SenhaHash: hash,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrTelefoneJaCadastrado
		}
		if err != nil {
			return fmt.Errorf("criar a conta: %w", err)
		}
		paciente, err := q.ComandoCriarPaciente(ctx, v["paciente"])
		if err != nil {
			return fmt.Errorf("criar o paciente: %w", err)
		}
		return q.ComandoCriarMembro(ctx, repository.ComandoCriarMembroParams{
			PacienteID: paciente,
			UsuarioID:  usuario,
			Papel:      "responsavel",
		})
	})
}

// RedefinirSenha troca a senha da conta do telefone e encerra as sessões dela.
// A troca altera `usuarios` antes de EncerrarSessoes, na mesma transação.
// Argumento: --telefone, obrigatório.
func RedefinirSenha(ctx context.Context, pool *pgxpool.Pool, entrada io.Reader, args []string) error {
	v, err := lerArgs(args, "telefone")
	if err != nil {
		return err
	}
	telefone, err := credencial.NormalizarTelefone(v["telefone"])
	if err != nil {
		return err
	}
	senha, err := lerSenha(entrada)
	if err != nil {
		return err
	}
	hash, err := credencial.GerarHash(senha)
	if err != nil {
		return err
	}
	return banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		usuario, err := repository.New(tx).ComandoRedefinirSenha(ctx, repository.ComandoRedefinirSenhaParams{
			SenhaHash: hash,
			Telefone:  telefone,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrContaInexistente
		}
		if err != nil {
			return fmt.Errorf("redefinir a senha: %w", err)
		}
		return conta.EncerrarSessoes(ctx, tx, usuario)
	})
}

// lerArgs aceita `--chave valor` e `--chave=valor`. Chave fora de `aceitas` e
// valor solto voltam erro sem ecoar o que veio, porque uma senha digitada por
// engano nos argumentos não pode ir para a saída.
func lerArgs(args []string, aceitas ...string) (map[string]string, error) {
	v := map[string]string{}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !strings.HasPrefix(arg, "--") {
			return nil, errors.New("argumento sem nome: use --chave valor")
		}
		chave, valor, comValor := strings.Cut(strings.TrimPrefix(arg, "--"), "=")
		if !contem(aceitas, chave) {
			return nil, fmt.Errorf("argumento desconhecido: use só --%s", strings.Join(aceitas, ", --"))
		}
		if !comValor {
			if i+1 >= len(args) || strings.HasPrefix(args[i+1], "--") {
				return nil, fmt.Errorf("--%s sem valor", chave)
			}
			i++
			valor = args[i]
		}
		if _, repetido := v[chave]; repetido {
			return nil, fmt.Errorf("--%s repetido", chave)
		}
		if strings.TrimSpace(valor) == "" {
			return nil, fmt.Errorf("--%s vazio", chave)
		}
		v[chave] = valor
	}
	for _, chave := range aceitas {
		if _, ok := v[chave]; !ok {
			return nil, fmt.Errorf("falta --%s", chave)
		}
	}
	return v, nil
}

// lerSenha lê a senha da entrada e tira só a quebra de linha do fim (LF ou CRLF).
func lerSenha(entrada io.Reader) (string, error) {
	bruto, err := io.ReadAll(io.LimitReader(entrada, limiteDaEntrada+1))
	if err != nil {
		return "", errors.New("ler a senha da entrada padrão")
	}
	if len(bruto) > limiteDaEntrada {
		return "", credencial.ErrSenhaLonga
	}
	senha, ok := strings.CutSuffix(string(bruto), "\n")
	if ok {
		senha = strings.TrimSuffix(senha, "\r")
	}
	return senha, nil
}

func contem(itens []string, alvo string) bool {
	for _, item := range itens {
		if item == alvo {
			return true
		}
	}
	return false
}
