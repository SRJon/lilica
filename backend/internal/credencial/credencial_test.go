package credencial

import (
	"encoding/base64"
	"errors"
	"strings"
	"testing"
)

func TestSenhaCerta(t *testing.T) {
	hash, err := GerarHash("senha-forte-123")
	if err != nil {
		t.Fatalf("GerarHash: %v", err)
	}
	if !Confere(hash, "senha-forte-123") {
		t.Fatal("Confere recusou a senha que gerou o hash")
	}
}

func TestSenhaErrada(t *testing.T) {
	hash, err := GerarHash("senha-forte-123")
	if err != nil {
		t.Fatalf("GerarHash: %v", err)
	}
	if Confere(hash, "outra-senha-456") {
		t.Fatal("Confere aceitou outra senha")
	}
	if Confere("nao-e-um-hash", "senha-forte-123") {
		t.Fatal("Confere aceitou hash mal formado")
	}
	if Confere("", "senha-forte-123") {
		t.Fatal("Confere aceitou hash vazio")
	}
}

func TestSenhaCurta(t *testing.T) {
	if _, err := GerarHash("1234567"); err == nil {
		t.Fatal("GerarHash aceitou senha de 7 caracteres")
	}
	if _, err := GerarHash("12345678"); err != nil {
		t.Fatalf("GerarHash recusou senha de 8 caracteres: %v", err)
	}
}

func TestHashDiferente(t *testing.T) {
	a, err := GerarHash("senha-forte-123")
	if err != nil {
		t.Fatalf("GerarHash: %v", err)
	}
	b, err := GerarHash("senha-forte-123")
	if err != nil {
		t.Fatalf("GerarHash: %v", err)
	}
	if a == b {
		t.Fatal("a mesma senha gerou dois hashes iguais")
	}
}

func TestTelefoneBrasil(t *testing.T) {
	got, err := NormalizarTelefone("(00) 00000-0000")
	if err != nil {
		t.Fatalf("NormalizarTelefone: %v", err)
	}
	if got != "+5500000000000" {
		t.Fatalf("got %q, quer %q", got, "+5500000000000")
	}
}

func TestTelefoneInvalido(t *testing.T) {
	if _, err := NormalizarTelefone("27 9999-1234x"); err == nil {
		t.Fatal("NormalizarTelefone aceitou texto com letras")
	}
	if _, err := NormalizarTelefone("27 9999-12345x"); err == nil {
		t.Fatal("NormalizarTelefone ignorou letra no meio de 11 digitos")
	}
	if _, err := NormalizarTelefone(""); err == nil {
		t.Fatal("NormalizarTelefone aceitou vazio")
	}
}

func TestTokenUnico(t *testing.T) {
	t1, h1, err := NovoToken()
	if err != nil {
		t.Fatalf("NovoToken: %v", err)
	}
	t2, _, err := NovoToken()
	if err != nil {
		t.Fatalf("NovoToken: %v", err)
	}
	if t1 == t2 {
		t.Fatal("dois tokens iguais")
	}
	raw, err := base64.RawURLEncoding.DecodeString(t1)
	if err != nil || len(raw) != 32 {
		t.Fatalf("token nao tem 32 bytes: len=%d err=%v", len(raw), err)
	}
	if string(h1) != string(HashDoToken(t1)) {
		t.Fatal("hash devolvido por NovoToken difere de HashDoToken")
	}
	if len(h1) != 32 {
		t.Fatalf("hash do token com %d bytes, quer 32", len(h1))
	}
}

func TestTelefoneComMais(t *testing.T) {
	casos := map[string]bool{
		"+5500000000000":   true,
		"+550000000000":    true,
		"+55000000000000":  false,
		"+550000000000000": false,
		"+1500000000000":   false,
	}
	for bruto, valido := range casos {
		if _, err := NormalizarTelefone(bruto); (err == nil) != valido {
			t.Errorf("NormalizarTelefone(%q): err = %v, válido esperado = %v", bruto, err, valido)
		}
	}
}

func TestHashGuardaParametros(t *testing.T) {
	hash, err := GerarHash("senha-de-teste")
	if err != nil {
		t.Fatal(err)
	}
	if prefixo := "$argon2id$v=19$m=19456,t=2,p=1$"; !strings.HasPrefix(hash, prefixo) {
		t.Errorf("hash sem o prefixo %q", prefixo)
	}
}

func TestLimitesDaSenha(t *testing.T) {
	if _, err := GerarHash(strings.Repeat("é", SenhaMaxima)); err != nil {
		t.Errorf("senha no limite: %v", err)
	}
	if _, err := GerarHash(strings.Repeat("a", SenhaMaxima+1)); !errors.Is(err, ErrSenhaLonga) {
		t.Errorf("erro = %v, quer ErrSenhaLonga", err)
	}
	if _, err := GerarHash("senha-certa\nsenha-certa"); !errors.Is(err, ErrSenhaInvalida) {
		t.Errorf("erro = %v, quer ErrSenhaInvalida", err)
	}
}
