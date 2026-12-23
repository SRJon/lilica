// Package credencial guarda senha (argon2id), telefone (E.164) e token de sessão.
package credencial

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

// SenhaMaxima vale para criar e para entrar. Com limites diferentes, a pessoa
// criaria uma senha que o login recusa.
const SenhaMaxima = 200

const (
	senhaMinima   = 8
	argonMemoriaK = 19 * 1024
	argonPassos   = 2
	argonFios     = 1
	argonTamChave = 32
	tamSal        = 16
	tamToken      = 32
)

var (
	ErrSenhaCurta       = errors.New("senha com menos de 8 caracteres")
	ErrSenhaLonga       = errors.New("senha com mais de 200 caracteres")
	ErrSenhaInvalida    = errors.New("senha com quebra de linha ou caractere de controle")
	ErrTelefoneInvalido = errors.New("telefone invalido")
	ErrHashInvalido     = errors.New("hash de senha mal formado")
)

// GerarHash devolve o hash argon2id no formato PHC, com os parâmetros dentro.
func GerarHash(senha string) (string, error) {
	if utf8.RuneCountInString(senha) < senhaMinima {
		return "", ErrSenhaCurta
	}
	if utf8.RuneCountInString(senha) > SenhaMaxima {
		return "", ErrSenhaLonga
	}
	// O campo de senha do app não digita esses caracteres.
	if strings.ContainsFunc(senha, unicode.IsControl) {
		return "", ErrSenhaInvalida
	}
	sal := make([]byte, tamSal)
	if _, err := rand.Read(sal); err != nil {
		return "", err
	}
	chave := argon2.IDKey([]byte(senha), sal, argonPassos, argonMemoriaK, argonFios, argonTamChave)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, argonMemoriaK, argonPassos, argonFios,
		base64.RawStdEncoding.EncodeToString(sal),
		base64.RawStdEncoding.EncodeToString(chave)), nil
}

// Confere compara a senha com o hash em tempo constante. Hash mal formado vira falso.
func Confere(hash, senha string) bool {
	memoria, passos, fios, sal, chave, err := lerHash(hash)
	if err != nil {
		return false
	}
	atual := argon2.IDKey([]byte(senha), sal, passos, memoria, fios, uint32(len(chave)))
	return subtle.ConstantTimeCompare(atual, chave) == 1
}

func lerHash(hash string) (memoria, passos uint32, fios uint8, sal, chave []byte, err error) {
	partes := strings.Split(hash, "$")
	if len(partes) != 6 || partes[0] != "" || partes[1] != "argon2id" {
		return 0, 0, 0, nil, nil, ErrHashInvalido
	}
	var versao int
	if _, err = fmt.Sscanf(partes[2], "v=%d", &versao); err != nil || versao != argon2.Version {
		return 0, 0, 0, nil, nil, ErrHashInvalido
	}
	var m, t, p uint32
	if _, err = fmt.Sscanf(partes[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return 0, 0, 0, nil, nil, ErrHashInvalido
	}
	if p == 0 || p > 255 || t == 0 || m == 0 {
		return 0, 0, 0, nil, nil, ErrHashInvalido
	}
	if sal, err = base64.RawStdEncoding.DecodeString(partes[4]); err != nil || len(sal) == 0 {
		return 0, 0, 0, nil, nil, ErrHashInvalido
	}
	if chave, err = base64.RawStdEncoding.DecodeString(partes[5]); err != nil || len(chave) == 0 {
		return 0, 0, 0, nil, nil, ErrHashInvalido
	}
	return m, t, uint8(p), sal, chave, nil
}

// NormalizarTelefone aceita máscara brasileira e devolve E.164.
// Sem "+", são 10 ou 11 dígitos (DDD + número) e entra o 55. Com "+", o 55 é obrigatório, com 12 ou 13 dígitos.
func NormalizarTelefone(bruto string) (string, error) {
	var digitos strings.Builder
	mais := false
	for i, r := range strings.TrimSpace(bruto) {
		switch {
		case unicode.IsDigit(r) && r < 128:
			digitos.WriteRune(r)
		case r == '+' && i == 0:
			mais = true
		case strings.ContainsRune("() -.", r):
		default:
			return "", ErrTelefoneInvalido
		}
	}
	n := digitos.String()
	if mais {
		if len(n) < 12 || len(n) > 13 || !strings.HasPrefix(n, "55") {
			return "", ErrTelefoneInvalido
		}
		return "+" + n, nil
	}
	if len(n) != 10 && len(n) != 11 {
		return "", ErrTelefoneInvalido
	}
	return "+55" + n, nil
}

// NovoToken gera 32 bytes aleatórios em base64url. O hash é o que o banco guarda.
func NovoToken() (token string, hash []byte, err error) {
	bruto := make([]byte, tamToken)
	if _, err = rand.Read(bruto); err != nil {
		return "", nil, err
	}
	token = base64.RawURLEncoding.EncodeToString(bruto)
	return token, HashDoToken(token), nil
}

// HashDoToken devolve o SHA-256 do token, que é o valor gravado no banco.
func HashDoToken(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}
