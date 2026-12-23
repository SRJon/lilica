# Imagem da API. As migrations entram no binário por go:embed.
FROM golang:1.27.3@sha256:e519d3b0a5b285e5aa53ab9eef02bc6bbb9cb04608389b743a136a9ce75f0d1e AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN mkdir /out && go build -trimpath -ldflags='-s -w' -o /out/ ./cmd/...

# Alpine, e não distroless: o healthcheck precisa do wget.
FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
# tzdata: a hora da dose e do resumo segue o fuso do paciente.
RUN apk add --no-cache ca-certificates tzdata \
  && adduser -D -H -u 10001 lilica
COPY --from=build /out/ /usr/local/bin/
USER 10001:10001
EXPOSE 8080
# start-period: as migrations executam na subida, antes de a porta abrir.
HEALTHCHECK --interval=15s --timeout=3s --start-period=60s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/api/saude"]
CMD ["api"]
