// Package db leva as migrações para dentro do binário.
package db

import "embed"

//go:embed migrations/*.sql
var Migracoes embed.FS
