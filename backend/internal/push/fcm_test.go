package push

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

const (
	caminhoTokenTeste = "/token"
	caminhoEnvioTeste = "/v1/projects/projeto-teste/messages:send"
)

// mensagemRecebida é o corpo que o FCM recebe, no formato da API HTTP v1.
type mensagemRecebida struct {
	Message struct {
		Token        string `json:"token"`
		Notification struct {
			Title string `json:"title"`
			Body  string `json:"body"`
		} `json:"notification"`
		Data    map[string]string `json:"data"`
		Android struct {
			Notification struct {
				ChannelID string `json:"channel_id"`
			} `json:"notification"`
		} `json:"android"`
	} `json:"message"`
}

// reescreve manda toda requisição para o servidor local, sem chamada à internet.
type reescreve struct {
	destino *url.URL
}

func (r reescreve) RoundTrip(req *http.Request) (*http.Response, error) {
	c := req.Clone(req.Context())
	c.URL.Scheme = r.destino.Scheme
	c.URL.Host = r.destino.Host
	c.Host = r.destino.Host
	return http.DefaultTransport.RoundTrip(c)
}

// aleatorio gera um valor de teste em tempo de execução. Nada vai para arquivo.
func aleatorio(t *testing.T) string {
	t.Helper()
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

// credencialTeste gera uma conta de serviço fictícia, com chave RSA nova.
func credencialTeste(t *testing.T) ([]byte, *rsa.PublicKey) {
	t.Helper()
	chave, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(chave)
	if err != nil {
		t.Fatal(err)
	}
	pemChave := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	credencial, err := json.Marshal(map[string]string{
		"type":         "service_account",
		"project_id":   "projeto-teste",
		"client_email": "envio@projeto-teste.example",
		"private_key":  string(pemChave),
		"token_uri":    "https://oauth2.googleapis.com/token",
	})
	if err != nil {
		t.Fatal(err)
	}
	return credencial, &chave.PublicKey
}

// verificaJWT confere a assinatura RS256 da asserção enviada ao token.
func verificaJWT(chave *rsa.PublicKey, jwt string) bool {
	partes := strings.Split(jwt, ".")
	if len(partes) != 3 {
		return false
	}
	assinatura, err := base64.RawURLEncoding.DecodeString(partes[2])
	if err != nil {
		return false
	}
	digest := sha256.Sum256([]byte(partes[0] + "." + partes[1]))
	return rsa.VerifyPKCS1v15(chave, crypto.SHA256, digest[:], assinatura) == nil
}

// tokenValido é o endpoint de token do teste: confere a asserção RS256 e
// entrega o token de acesso.
func tokenValido(chavePublica *rsa.PublicKey, acesso string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil || !verificaJWT(chavePublica, r.PostForm.Get("assertion")) {
			http.Error(w, "asserção recusada", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"access_token":%q,"expires_in":3600,"token_type":"Bearer"}`, acesso)
	}
}

// fcmComServidor monta o emissor contra um servidor local, com os dois
// endpoints dados. O cliente não tem Timeout: o prazo é do emissor.
func fcmComServidor(t *testing.T, credencial []byte, token, envio http.HandlerFunc) *FCM {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc(caminhoTokenTeste, token)
	mux.HandleFunc(caminhoEnvioTeste, envio)

	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	destino, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	cliente := &http.Client{Transport: reescreve{destino: destino}}

	f, err := NovoFCM(context.Background(), credencial, cliente)
	if err != nil {
		t.Fatalf("NovoFCM: %v", err)
	}
	return f
}

// fcmTeste monta o emissor contra um servidor local. Devolve o emissor e o
// token de acesso que o servidor entrega.
func fcmTeste(t *testing.T, envio http.HandlerFunc) (*FCM, string) {
	t.Helper()
	credencial, chavePublica := credencialTeste(t)
	acesso := aleatorio(t)
	return fcmComServidor(t, credencial, tokenValido(chavePublica, acesso), envio), acesso
}

// RF-12: o aviso leva título e corpo fixos, o token e o canal Android avisos.
func TestEnvia(t *testing.T) {
	var recebido mensagemRecebida
	var autorizacao string
	f, acesso := fcmTeste(t, func(w http.ResponseWriter, r *http.Request) {
		autorizacao = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&recebido); err != nil {
			t.Errorf("corpo ilegível: %v", err)
			http.Error(w, "corpo", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	})

	token := aleatorio(t)
	if err := f.Enviar(context.Background(), token, TipoLembreteDose); err != nil {
		t.Fatalf("Enviar: %v", err)
	}

	titulo, corpo, _ := TextoDe(TipoLembreteDose)
	m := recebido.Message
	if m.Token != token {
		t.Errorf("token = %q, quer %q", m.Token, token)
	}
	if m.Notification.Title != titulo {
		t.Errorf("title = %q, quer %q", m.Notification.Title, titulo)
	}
	if m.Notification.Body != corpo {
		t.Errorf("body = %q, quer %q", m.Notification.Body, corpo)
	}
	if m.Android.Notification.ChannelID != "avisos" {
		t.Errorf("canal Android = %q, quer avisos", m.Android.Notification.ChannelID)
	}
	if autorizacao != "Bearer "+acesso {
		t.Errorf("Authorization = %q, quer Bearer com o token de acesso", autorizacao)
	}
}

// RF-12: o corpo não leva nenhuma chave de dado além de tipo.
func TestSemDadoDeSaude(t *testing.T) {
	var recebido mensagemRecebida
	f, _ := fcmTeste(t, func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&recebido); err != nil {
			t.Errorf("corpo ilegível: %v", err)
		}
		w.WriteHeader(http.StatusOK)
	})

	if err := f.Enviar(context.Background(), aleatorio(t), TipoDoseAtrasada); err != nil {
		t.Fatalf("Enviar: %v", err)
	}

	dados := recebido.Message.Data
	if len(dados) != 1 {
		t.Fatalf("data tem %d chaves, quer só tipo: %v", len(dados), dados)
	}
	if dados["tipo"] != string(TipoDoseAtrasada) {
		t.Errorf("data.tipo = %q, quer %q", dados["tipo"], TipoDoseAtrasada)
	}
}

// RF-12: tipo fora da lista de avisos não chega ao provedor.
func TestTipoForaDaListaNaoEnvia(t *testing.T) {
	chamado := false
	f, _ := fcmTeste(t, func(w http.ResponseWriter, r *http.Request) {
		chamado = true
		w.WriteHeader(http.StatusOK)
	})

	if err := f.Enviar(context.Background(), aleatorio(t), Tipo("tipo_que_nao_existe")); err == nil {
		t.Fatal("Enviar aceitou tipo fora da lista")
	}
	if chamado {
		t.Fatal("Enviar chamou o provedor para tipo fora da lista")
	}
}

// RF-12: só 404 com UNREGISTERED no corpo devolve ErrTokenInvalido. O resto,
// inclusive 404 de project_id errado e 404 sem o código, é erro comum: apagar
// aparelho por engano custa mais que repetir o aviso.
func TestTokenInvalido(t *testing.T) {
	const notFoundProjeto = `{"error":{"code":404,"status":"NOT_FOUND","message":"Requested entity was not found."}}`
	casos := map[string]struct {
		status   int
		corpo    string
		invalido bool
	}{
		"404 com UNREGISTERED": {
			status:   http.StatusNotFound,
			corpo:    `{"error":{"code":404,"status":"NOT_FOUND","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}`,
			invalido: true,
		},
		"404 sem corpo": {
			status: http.StatusNotFound,
		},
		"404 de project_id errado": {
			status: http.StatusNotFound,
			corpo:  notFoundProjeto,
		},
		"400 com UNREGISTERED": {
			status: http.StatusBadRequest,
			corpo:  `{"error":{"code":400,"status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}`,
		},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			f, _ := fcmTeste(t, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(caso.status)
				if caso.corpo != "" {
					w.Write([]byte(caso.corpo))
				}
			})
			err := f.Enviar(context.Background(), aleatorio(t), TipoLembreteDose)
			if err == nil {
				t.Fatal("recusa do provedor não devolveu erro")
			}
			if got := errors.Is(err, ErrTokenInvalido); got != caso.invalido {
				t.Fatalf("ErrTokenInvalido = %v, quer %v (erro: %v)", got, caso.invalido, err)
			}
		})
	}
}

// RF-12: 503 volta erro comum, sem a credencial nem o token do aparelho.
func TestFalhaTemporaria(t *testing.T) {
	f, acesso := fcmTeste(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	})

	token := aleatorio(t)
	err := f.Enviar(context.Background(), token, TipoLembreteDose)
	if err == nil {
		t.Fatal("503 não devolveu erro")
	}
	if errors.Is(err, ErrTokenInvalido) {
		t.Fatal("503 foi tratado como token inválido")
	}
	texto := err.Error()
	for _, segredo := range []string{token, acesso, "PRIVATE KEY"} {
		if strings.Contains(texto, segredo) {
			t.Errorf("erro vaza %q: %s", segredo, texto)
		}
	}
}

// RF-12: servidor lento volta erro dentro do prazo. O prazo padrão é 10 s e
// o teste usa um valor curto, para não gastar 10 s em toda execução.
func TestPrazo(t *testing.T) {
	fim := make(chan struct{})
	f, _ := fcmTeste(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-fim:
		case <-time.After(5 * time.Second):
		}
	})
	t.Cleanup(func() { close(fim) })
	f.prazo = 300 * time.Millisecond

	inicio := time.Now()
	err := f.Enviar(context.Background(), aleatorio(t), TipoLembreteDose)
	decorrido := time.Since(inicio)
	if err == nil {
		t.Fatal("servidor lento não devolveu erro")
	}
	if decorrido > 2*time.Second {
		t.Fatalf("erro em %v, quer perto de 300 ms", decorrido)
	}
}

// RF-12: servidor de token lento volta erro dentro do prazo. O cliente não tem
// Timeout, então o limite tem de vir do emissor.
func TestPrazoToken(t *testing.T) {
	credencial, _ := credencialTeste(t)
	fim := make(chan struct{})
	f := fcmComServidor(t, credencial, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-fim:
		case <-time.After(3 * time.Second):
		}
	}, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	t.Cleanup(func() { close(fim) })
	f.prazo = 300 * time.Millisecond

	inicio := time.Now()
	err := f.Enviar(context.Background(), aleatorio(t), TipoLembreteDose)
	decorrido := time.Since(inicio)
	if err == nil {
		t.Fatal("token lento não devolveu erro")
	}
	if decorrido > 2*time.Second {
		t.Fatalf("erro em %v, quer perto de 300 ms", decorrido)
	}
}

// RF-12: a espera pela busca do token respeita o contexto do envio. Um envio
// com prazo curto não fica na fila atrás da busca de outro envio.
func TestEsperaTrava(t *testing.T) {
	credencial, _ := credencialTeste(t)
	tokenA, tokenB := aleatorio(t), aleatorio(t)
	chegou := make(chan struct{}, 1)
	fim := make(chan struct{})
	f := fcmComServidor(t, credencial, func(w http.ResponseWriter, r *http.Request) {
		select {
		case chegou <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
		case <-fim:
		case <-time.After(3 * time.Second):
		}
	}, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	t.Cleanup(func() { close(fim) })
	f.prazo = 1500 * time.Millisecond

	primeiro := make(chan error, 1)
	go func() {
		primeiro <- f.Enviar(context.Background(), tokenA, TipoLembreteDose)
	}()
	select {
	case <-chegou:
	case <-time.After(2 * time.Second):
		t.Fatal("a primeira busca do token não chegou ao servidor")
	}

	ctx, cancelar := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancelar()
	inicio := time.Now()
	err := f.Enviar(ctx, tokenB, TipoLembreteDose)
	decorrido := time.Since(inicio)
	if err == nil {
		t.Fatal("envio sem token não devolveu erro")
	}
	if decorrido > 900*time.Millisecond {
		t.Fatalf("envio com prazo de 200 ms esperou %v pela busca de outro envio", decorrido)
	}
	<-primeiro
}

// RF-12: o prazo padrão do emissor é 10 s.
func TestPadraoDezSegundos(t *testing.T) {
	credencial, _ := credencialTeste(t)
	f, err := NovoFCM(context.Background(), credencial, nil)
	if err != nil {
		t.Fatalf("NovoFCM: %v", err)
	}
	if f.prazo != 10*time.Second {
		t.Fatalf("prazo = %v, quer 10 s", f.prazo)
	}
}

// RF-12: a subida não depende da rede. Com o provedor fora do ar, NovoFCM
// funciona e o envio volta erro comum, sem ser token inválido.
func TestSobeSemRede(t *testing.T) {
	credencial, _ := credencialTeste(t)
	morto := httptest.NewServer(http.NotFoundHandler())
	destino, err := url.Parse(morto.URL)
	if err != nil {
		t.Fatal(err)
	}
	morto.Close()
	cliente := &http.Client{Transport: reescreve{destino: destino}}

	f, err := NovoFCM(context.Background(), credencial, cliente)
	if err != nil {
		t.Fatalf("NovoFCM sem rede: %v", err)
	}
	err = f.Enviar(context.Background(), aleatorio(t), TipoLembreteDose)
	if err == nil {
		t.Fatal("envio com o provedor fora do ar não devolveu erro")
	}
	if errors.Is(err, ErrTokenInvalido) {
		t.Fatal("provedor fora do ar foi tratado como token inválido")
	}
}

// RF-12: o erro do oauth não leva o corpo da resposta do provedor.
func TestErroDeTokenNaoVazaResposta(t *testing.T) {
	credencial, _ := credencialTeste(t)
	corpoSecreto := aleatorio(t)
	mux := http.NewServeMux()
	mux.HandleFunc(caminhoTokenTeste, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(corpoSecreto))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	destino, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	cliente := &http.Client{Transport: reescreve{destino: destino}}

	f, err := NovoFCM(context.Background(), credencial, cliente)
	if err != nil {
		t.Fatalf("NovoFCM: %v", err)
	}
	err = f.Enviar(context.Background(), aleatorio(t), TipoLembreteDose)
	if err == nil {
		t.Fatal("token recusado não devolveu erro")
	}
	if strings.Contains(err.Error(), corpoSecreto) {
		t.Fatalf("erro vaza a resposta do provedor: %s", err)
	}
}
