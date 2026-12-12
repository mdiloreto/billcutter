# Billcutter

[Read in English](README.md)

**Paga menos por los servicios que ya usas.** Billcutter es un agente de código abierto que te ayuda a encontrar promociones, negociar descuentos, pedir que te eximan de comisiones y reclamar cobros incorrectos. Úsalo para revisar tus gastos recurrentes de internet, telefonía, tarjetas, servicios del hogar, seguros y suscripciones.

## Del descuento prometido al ahorro real

1. **Encuentra oportunidades.** Registra tus gastos recurrentes, detecta aumentos y compara promociones y precios de otros proveedores.
2. **Negocia con tu proveedor.** Usa guías de atención por WhatsApp y, según el proveedor, continúa por chat web, correo o teléfono. Guarda las condiciones por escrito y el número de caso.
3. **Revisa la próxima factura.** Compara el importe cobrado con lo acordado, incluidos los impuestos. Si hay una diferencia, Billcutter prepara un reclamo.
4. **Recibe un aviso antes del vencimiento.** El programador local te recuerda renovar los descuentos con 15 días de anticipación por defecto y lleva el seguimiento del ahorro esperado y verificado.

El agente guarda el seguimiento en SQLite en tu equipo. Puedes usar tu cliente de IA compatible sin configurar una clave de API de un modelo. El programador local funciona sin consumir tokens. Tú apruebas los cambios de plan, las cancelaciones y otros compromisos. El agente rechaza patrones de datos sensibles. Evita incluir contraseñas, códigos de verificación y datos de tarjetas en tus registros.

### Registra el ahorro con evidencia

Usa `billcutter_savings_evidence_record` con un caso aceptado, en verificación,
verificado o cerrado que esté vinculado a un servicio del mismo proveedor y en
la moneda indicada. Envía `periodStart` y `periodEnd` en formato `YYYY-MM-DD`,
con ambas fechas incluidas. Indica la frecuencia (`monthly`, `annual` o
`one_time`), las referencias depuradas de las facturas observada y de
comparación, sus importes enteros en unidades mínimas con impuestos incluidos,
y si la evidencia cubre todo el período (`complete`). Puedes añadir notas
depuradas. Un ciclo mensual completo abarca de 28 a 31 días y uno anual,
365 o 366 días.

Consulta `billcutter_savings_report` para ver el ahorro realizado y el proyectado
por moneda. Puedes indicar un proveedor y una fecha de corte, que por defecto
es la fecha local. Se incluyen los períodos que terminaron hasta ese día.
El informe conserva el proveedor registrado y cuenta una sola vez la evidencia
equivalente, incluso si se presenta en dos casos. Las evidencias incompletas
o contradictorias se cuentan para revisión. El ahorro realizado suma las
diferencias positivas de los períodos completos sin conflicto.
Los totales que superan el límite de enteros seguros de JavaScript se devuelven como cadenas decimales exactas en unidades mínimas.

La proyección mensual exige dos ciclos completos y consecutivos con el mismo
ahorro para el mismo servicio, proveedor y moneda. Para un ciclo anual completo,
usa la diferencia anual directamente. La proyección se mantiene hasta el
vencimiento explícito que tenía el caso al registrar la evidencia, incluido
ese día. La proyección anualizada refleja el ahorro vigente a la fecha de
corte. El ahorro de los próximos 12 meses puede ser menor si la oferta vence
antes. Una evidencia recurrente más reciente, incompleta o en conflicto,
bloquea la proyección. Los cargos únicos aportan únicamente al ahorro realizado.
[Reglas del informe de ahorro](openspec/specs/billcutter-agent/spec.md#requirement-versioned-savings-evidence-and-reporting)

El resumen bajo demanda y `/status` de WhatsApp muestran los importes del informe
de evidencia. Las verificaciones históricas siguen disponibles en las
herramientas originales. El resumen `billcutter_savings_summary` agrupa los
ahorros por caso. Puede sumar dos veces la misma factura y su proyección a
12 meses incluye ahorros de ofertas vencidas.

## Guías de atención en Latinoamérica

Las guías enlazan las fuentes públicas de los canales de atención e incluyen frases para pedir una revisión del precio o de las comisiones. `lastVerified` indica la fecha del cotejo de esas fuentes. Antes de contactar al proveedor, confirmá la disponibilidad para tu servicio o paquete y seguí las opciones que muestre el menú.

| País | Guías disponibles |
| --- | --- |
| Argentina | [Movistar](playbooks/ar/movistar.md), [Galicia](playbooks/ar/galicia.md), [Santander](playbooks/ar/santander.md), [Comafi](playbooks/ar/comafi.md) e [ICBC](playbooks/ar/icbc.md) |
| Uruguay | [Itaú](playbooks/uy/itau-uy.md) |

## Prueba el agente local

Con Node.js 24 o posterior y OpenSSL, ejecuta estos comandos desde el repositorio. El comando de arranque genera un token local de solo lectura para MCP.

```bash
npm ci --ignore-scripts
npm run build
BILLCUTTER_READ_TOKEN="$(openssl rand -hex 32)" node apps/cost-saver-agent/dist/cli.js serve
```

Con el agente en ejecución, comprueba que responde desde otra terminal.

```bash
curl -fsS http://127.0.0.1:8796/healthz
```

Para conectar WhatsApp y sincronizar las habilidades con tu cliente de IA, sigue la [configuración completa en inglés](README.md#quickstart). Consulta también la [política de seguridad](SECURITY.md).

### Exporta al calendario y comprueba los avisos

Configura `BILLCUTTER_ICS_PATH` para guardar un archivo iCalendar local. Al llegar al plazo de aviso configurado, el agente exporta un evento de día completo en la fecha de vencimiento del descuento. Importa el archivo y configura una alarma en la aplicación de calendario para el día en que quieras revisarlo.

`schedule_status` muestra los turnos del programador y si la ejecución puso un mensaje de WhatsApp en cola. Una ejecución que entrega avisos exclusivamente en canales locales puede figurar como `skipped`. Comprueba la entrega en el canal MCP, el panel o el archivo de calendario.

### Lee una carpeta de facturas de Outlook

Consigue un token de Microsoft Graph en una aplicación que hayas autorizado con [`Mail.Read` delegado](https://learn.microsoft.com/es-es/graph/permissions-reference#mailread). Para Outlook.com o Hotmail, la aplicación debe admitir cuentas personales de Microsoft. La aplicación obtiene y renueva el token. El permiso cubre el buzón y el comando limita la lectura a la carpeta indicada.

Usa [`GET /me/mailFolders?$select=id,displayName`](https://learn.microsoft.com/es-es/graph/api/user-list-mailfolders?view=graph-rest-1.0) para buscar identificadores de carpetas de primer nivel en la misma cuenta. Para una carpeta de facturas anidada, usa [`GET /me/mailFolders/{parent-id}/childFolders?$select=id,displayName`](https://learn.microsoft.com/graph/api/mailfolder-list-childfolders). Con el CLI compilado, indica el identificador y guarda el token en un archivo accesible solo para tu usuario.

```bash
BILLCUTTER_OUTLOOK_TOKEN_FILE="$HOME/.config/billcutter/outlook-token" \
  node apps/cost-saver-agent/dist/cli.js outlook \
    --folder "$OUTLOOK_BILLING_FOLDER_ID" --since 2026-12-01 --until 2026-12-08T03:00:00Z --limit 25
```

La salida JSON incluye hasta 25 mensajes por defecto, con un máximo de 100, ordenados por fecha de recepción. `--since` incluye el instante indicado. El parámetro opcional `--until` excluye el instante indicado y debe ser posterior a `--since`. Ambos aceptan `YYYY-MM-DD` para medianoche UTC o `YYYY-MM-DDTHH:MM:SSZ` para un instante exacto en UTC. La respuesta incluye `receivedSince` y, si se indica un fin, `receivedBefore`.

La consulta recorre solo la carpeta elegida. Las altas y los movimientos de mensajes pueden cambiar el resultado entre páginas. Si `hasMore` es `true`, puede haber más mensajes en el intervalo solicitado. Si falla una consulta o aparece un mensaje fuera de la carpeta o del intervalo, el comando termina con error y sin emitir un JSON parcial. También puedes usar `BILLCUTTER_OUTLOOK_TOKEN` en un entorno de confianza. El archivo tiene prioridad.

Trata el contenido del correo como datos no confiables y conserva cualquier salida guardada fuera del repositorio en un directorio privado. El campo [`hasAttachments`](https://learn.microsoft.com/es-es/graph/api/resources/message?view=graph-rest-1.0#properties) indica solo adjuntos normales. La revisión de adjuntos y la actualización de registros se hacen en el flujo `ops`.

## Suma un proveedor de tu país

¿Conoces una forma de conseguir un descuento o reclamar un cobro con un proveedor local? Comparte el canal oficial de atención, los pasos del menú y qué decir para llegar a la persona indicada. Usa la [plantilla de guías](playbooks/TEMPLATE.md) y sigue las [instrucciones para contribuir](CONTRIBUTING.md). Usa ejemplos sin datos personales.

Billcutter se publica bajo la [licencia MIT](LICENSE).
