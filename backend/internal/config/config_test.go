package config

import (
	"strings"
	"testing"
)

func ambiente(vars map[string]string) func(string) string {
	return func(nome string) string { return vars[nome] }
}

func TestLerCompleto(t *testing.T) {
	cfg, err := Ler(ambiente(map[string]string{
		"DATABASE_URL":           "postgres://u@h/db",
		"PORTA":                  "9090",
		"LILICA_URL_PUBLICA":     "https://lilica.example",
		"FCM_CREDENCIAL_ARQUIVO": "/run/secrets/fcm.json",
		"LILICA_COOKIE_SEGURO":   "false",
	}))
	if err != nil {
		t.Fatalf("erro inesperado: %v", err)
	}
	if cfg.URLBanco != "postgres://u@h/db" {
		t.Errorf("URLBanco = %q", cfg.URLBanco)
	}
	if cfg.Porta != "9090" {
		t.Errorf("Porta = %q", cfg.Porta)
	}
	if cfg.URLPublica != "https://lilica.example" {
		t.Errorf("URLPublica = %q", cfg.URLPublica)
	}
	if cfg.ArquivoFCM != "/run/secrets/fcm.json" {
		t.Errorf("ArquivoFCM = %q", cfg.ArquivoFCM)
	}
	if cfg.CookieSeguro {
		t.Errorf("CookieSeguro = true, esperado false")
	}
}

func TestLerSemBanco(t *testing.T) {
	_, err := Ler(ambiente(map[string]string{}))
	if err == nil {
		t.Fatal("esperado erro sem DATABASE_URL")
	}
	if !strings.Contains(err.Error(), "DATABASE_URL") {
		t.Errorf("erro não cita a variável: %v", err)
	}
}

func TestLerNaoVazaValor(t *testing.T) {
	_, err := Ler(ambiente(map[string]string{
		"DATABASE_URL":         "postgres://segredo@h/db",
		"LILICA_COOKIE_SEGURO": "talvez-123",
	}))
	if err == nil {
		t.Fatal("esperado erro com LILICA_COOKIE_SEGURO inválido")
	}
	if !strings.Contains(err.Error(), "LILICA_COOKIE_SEGURO") {
		t.Errorf("erro não cita a variável: %v", err)
	}
	if strings.Contains(err.Error(), "talvez-123") {
		t.Errorf("erro vazou o valor: %v", err)
	}
}

func TestCookieSeguroPorPadrao(t *testing.T) {
	cfg, err := Ler(ambiente(map[string]string{"DATABASE_URL": "postgres://h/db"}))
	if err != nil {
		t.Fatalf("erro inesperado: %v", err)
	}
	if !cfg.CookieSeguro {
		t.Error("CookieSeguro deveria ser verdadeiro por padrão")
	}
}

func TestSemFCM(t *testing.T) {
	cfg, err := Ler(ambiente(map[string]string{"DATABASE_URL": "postgres://h/db"}))
	if err != nil {
		t.Fatalf("erro inesperado sem FCM: %v", err)
	}
	if cfg.ArquivoFCM != "" {
		t.Errorf("ArquivoFCM = %q, esperado vazio", cfg.ArquivoFCM)
	}
}
