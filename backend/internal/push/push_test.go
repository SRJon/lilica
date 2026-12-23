package push

import (
	"context"
	"strings"
	"testing"
)

func TestTodoTipoTemTexto(t *testing.T) {
	tipos := Tipos()
	if len(tipos) == 0 {
		t.Fatal("Tipos devolveu lista vazia")
	}
	for _, tipo := range tipos {
		titulo, corpo, ok := TextoDe(tipo)
		if !ok {
			t.Errorf("TextoDe(%q) devolveu ok falso", tipo)
			continue
		}
		if strings.TrimSpace(titulo) == "" {
			t.Errorf("TextoDe(%q) devolveu título vazio", tipo)
		}
		if strings.TrimSpace(corpo) == "" {
			t.Errorf("TextoDe(%q) devolveu corpo vazio", tipo)
		}
	}
}

// A spec lista 12 avisos (6 de dose e 6 outros). Nova constante exige revisar a lista.
func TestQuantidadeDeTipos(t *testing.T) {
	if n := len(Tipos()); n != 12 {
		t.Fatalf("Tipos: esperava 12 avisos da spec, veio %d", n)
	}
}

func TestTipoDesconhecido(t *testing.T) {
	_, _, ok := TextoDe(Tipo("tipo_que_nao_existe"))
	if ok {
		t.Fatal("TextoDe aceitou tipo fora da lista")
	}
}

// RF-12: texto fixo por tipo, sem parâmetro. Nenhum texto traz marcador de formato.
func TestTextoGenerico(t *testing.T) {
	marcadores := []string{"%", "{", "}", "<", ">", "$"}
	for _, tipo := range Tipos() {
		titulo, corpo, ok := TextoDe(tipo)
		if !ok {
			t.Fatalf("TextoDe(%q) devolveu ok falso", tipo)
		}
		for _, texto := range []string{titulo, corpo} {
			for _, m := range marcadores {
				if strings.Contains(texto, m) {
					t.Errorf("texto de %q tem marcador de formato %q: %q", tipo, m, texto)
				}
			}
		}
	}
}

func TestFalsoGuarda(t *testing.T) {
	f := &Falso{}
	ctx := context.Background()
	if err := f.Enviar(ctx, "token-a", TipoLembreteDose); err != nil {
		t.Fatalf("primeiro Enviar: %v", err)
	}
	if err := f.Enviar(ctx, "token-b", TipoResumoDoDia); err != nil {
		t.Fatalf("segundo Enviar: %v", err)
	}
	envios := f.Envios()
	if len(envios) != 2 {
		t.Fatalf("Envios: esperava 2, veio %d", len(envios))
	}
	if envios[0].Token != "token-a" || envios[0].Tipo != TipoLembreteDose {
		t.Errorf("primeiro envio fora de ordem: %+v", envios[0])
	}
	if envios[1].Token != "token-b" || envios[1].Tipo != TipoResumoDoDia {
		t.Errorf("segundo envio fora de ordem: %+v", envios[1])
	}
}

func TestFalsoErroProgramado(t *testing.T) {
	f := &Falso{}
	f.Programar(ErrTokenInvalido)
	if err := f.Enviar(context.Background(), "token-a", TipoLembreteDose); err != ErrTokenInvalido {
		t.Fatalf("Enviar: esperava ErrTokenInvalido, veio %v", err)
	}
}

func TestMudoNaoEnvia(t *testing.T) {
	var e Emissor = Mudo{}
	if err := e.Enviar(context.Background(), "token-a", TipoLembreteDose); err != nil {
		t.Fatalf("Mudo.Enviar: %v", err)
	}
}
