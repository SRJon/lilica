# Imagem da web: exportação estática do Expo servida pelo Nginx.
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /src
ENV CI=1 EXPO_NO_TELEMETRY=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Configuração pública do Firebase, lida no build. Sem ela, a web não oferece push.
ARG EXPO_PUBLIC_FIREBASE_API_KEY=
ARG EXPO_PUBLIC_FIREBASE_PROJECT_ID=
ARG EXPO_PUBLIC_FIREBASE_SENDER_ID=
ARG EXPO_PUBLIC_FIREBASE_APP_ID=
ARG EXPO_PUBLIC_FIREBASE_VAPID=
# Dois workers: o Metro abre um por núcleo e esgota a memória de máquina pequena.
RUN npx expo export -p web --output-dir dist --max-workers 2

FROM nginxinc/nginx-unprivileged:1.30.6-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/saude-web"]
