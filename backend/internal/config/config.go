// Package config lê a configuração da API a partir do ambiente.
package config

import (
	"errors"
	"fmt"
	"strconv"
)

// Config guarda a configuração lida do ambiente.
type Config struct {
	URLBanco     string
	Porta        string
	URLPublica   string
	ArquivoFCM   string
	CookieSeguro bool
}

// Ler monta a Config a partir de getenv. Erro cita o nome da variável, nunca o valor.
func Ler(getenv func(string) string) (Config, error) {
	banco := getenv("DATABASE_URL")
	if banco == "" {
		return Config{}, errors.New("variável obrigatória ausente: DATABASE_URL")
	}

	porta := getenv("PORTA")
	if porta == "" {
		porta = "8080"
	}

	cookieSeguro := true
	if bruto := getenv("LILICA_COOKIE_SEGURO"); bruto != "" {
		valor, err := strconv.ParseBool(bruto)
		if err != nil {
			return Config{}, fmt.Errorf("variável inválida: LILICA_COOKIE_SEGURO não é booleano")
		}
		cookieSeguro = valor
	}

	return Config{
		URLBanco:     banco,
		Porta:        porta,
		URLPublica:   getenv("LILICA_URL_PUBLICA"),
		ArquivoFCM:   getenv("FCM_CREDENCIAL_ARQUIVO"),
		CookieSeguro: cookieSeguro,
	}, nil
}
