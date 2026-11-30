# Avisos de cuota vencida por WhatsApp — Lubox Cross

Todos los días a las **10:00 (hora de Argentina)** Vercel revisa los alumnos guardados en Neon. A cada alumno cuya cuota lleva vencida **más días que el plazo configurado** en la app, que **aceptó recibir avisos** y que tiene un WhatsApp válido, le llega **un único mensaje** por ese vencimiento. Cuando se registra el próximo pago empieza un ciclo nuevo.

El envío usa la **API oficial de WhatsApp (Cloud API de Meta)** con una plantilla aprobada. No hace falta tener el celular prendido ni WhatsApp Web abierto.

## 1. Meta: cuenta y número

1. Entrar a <https://developers.facebook.com/apps>, crear una app de tipo **Empresa** y agregarle el producto **WhatsApp**.
2. En **WhatsApp → Configuración de la API**, agregar el número del gimnasio (no puede estar usándose en la app común de WhatsApp; si lo está, hay que darlo de baja ahí o usar otro número) y verificarlo por SMS.
3. Anotar el **Identificador del número de teléfono** (Phone Number ID, 15 dígitos). No confundir con el identificador de la cuenta de WhatsApp Business.
4. Agregar un método de pago en el administrador de WhatsApp. Meta cobra por cada mensaje de plantilla de categoría Utilidad entregado.
5. Para enviar a cualquier número (no solo a los de prueba), completar la **verificación del negocio** en el Business Manager.

### Token permanente
El token que aparece en la pantalla de la API dura 24 horas. Para producción:
1. Business Manager → **Configuración del negocio → Usuarios del sistema** → crear un usuario de sistema (Administrador).
2. **Asignar activos**: la app y la cuenta de WhatsApp, con control total.
3. **Generar token**: elegir la app, vencimiento **Nunca**, permisos `whatsapp_business_messaging` y `whatsapp_business_management`.

## 2. La plantilla del mensaje

En **Administrador de WhatsApp → Plantillas de mensajes → Crear plantilla**:

- Categoría: **Utilidad** (es un recordatorio de pago, no publicidad).
- Nombre: `lubox_cuota_atrasada`
- Idioma: **Español (ARG)** → código `es_AR`
- Cuerpo, con tres variables **en este orden**:

```
Hola {{1}}, te escribimos de {{3}}. Tu cuota está vencida hace {{2}} días. Cuando puedas, regularizá tu situación en el gimnasio o envianos el comprobante por este medio. Si ya abonaste, desestimá este mensaje.

Si no querés recibir más avisos, respondé BAJA.
```

- Ejemplos para la revisión: `{{1}}` Martina, `{{2}}` 15, `{{3}}` Lubox Cross.

La app manda: `{{1}}` nombre del alumno, `{{2}}` días de atraso, `{{3}}` nombre del gimnasio (`WHATSAPP_BUSINESS_NAME`). Si se cambia el texto, la plantilla tiene que seguir teniendo exactamente esas tres variables. La aprobación suele tardar desde minutos hasta 24 h.

## 3. Variables en Vercel

**Settings → Environment Variables** (entorno Production):

| Variable | Valor |
| --- | --- |
| `WHATSAPP_ACCESS_TOKEN` | El token permanente del paso 1 |
| `WHATSAPP_PHONE_NUMBER_ID` | El Phone Number ID |
| `WHATSAPP_TEMPLATE_NAME` | `lubox_cuota_atrasada` |
| `WHATSAPP_TEMPLATE_LANGUAGE` | `es_AR` |
| `WHATSAPP_BUSINESS_NAME` | `Lubox Cross` |
| `CRON_SECRET` | Texto aleatorio largo (Vercel lo usa para llamar al cron) |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Texto inventado, se repite en Meta en el paso 4 |
| `WHATSAPP_APP_SECRET` | Meta → la app → **Configuración de la app → Básica → Clave secreta de la app** |

**Importante:** si existe `WHATSAPP_GRAPH_VERSION=v27.0`, borrarla. Esa versión de la API no existe y hacía fallar todos los envíos (ahora el código la ignora y usa `v25.0`, pero conviene no dejarla).

Después de cargar las variables: **Deployments → Redeploy** de producción.

## 4. Webhook (saber si el aviso llegó)

Meta acepta el mensaje al instante, pero recién después informa si se **entregó**, se **leyó** o **falló** (por ejemplo, un número sin WhatsApp). Para verlo en la app:

1. Meta → la app → **WhatsApp → Configuración → Webhook → Editar**.
2. URL de devolución de llamada: `https://lubox.vercel.app/api/whatsapp/webhook`
3. Token de verificación: el mismo valor de `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
4. **Verificar y guardar**, y en **Campos del webhook** suscribirse a `messages`.

Con el webhook activo, si un alumno responde **BAJA** (o STOP), se le desactivan los avisos automáticamente.

## 5. Probar

1. En Lubox, tocar el botón circular **L** e iniciar sesión.
2. En **Conexión con WhatsApp** tienen que aparecer todos los ítems en verde. Si falta algo, la app dice qué variable.
3. Crear un alumno de prueba con **tu propio número**, marcar "Aceptó recibir recordatorios" y poner un último pago de hace 60 días.
4. Activar los recordatorios, guardar, y tocar **Revisar y enviar ahora**.
5. Debería llegarte el mensaje y verse en **Últimos avisos** como Enviado → Entregado → Leído.

Mientras la app de Meta esté en modo de prueba, solo se puede enviar a los números agregados en **Configuración de la API → Para → Administrar lista de números** (error 131030 si no está). Meta a veces guarda los números argentinos de esa lista con el formato viejo (+54 área 15 número); en producción el formato que usa Lubox (+54 9 área número) es el correcto.

## Errores frecuentes

Los mensajes de error aparecen en la app (Últimos avisos) y en **Vercel → Logs**.

| Código | Qué significa |
| --- | --- |
| 190 | El token venció: generar el token permanente del paso 1. |
| 131030 | Número no agregado a la lista de prueba de Meta. |
| 131026 | El número no tiene WhatsApp o no puede recibir mensajes. |
| 132001 | La plantilla no existe o no está aprobada en `es_AR`. |
| 132000 | La plantilla no tiene exactamente 3 variables. |
| 131049 | Meta no lo entregó para cuidar la experiencia del usuario; se reintenta al día siguiente. |

Los avisos que fallan se reintentan en la revisión del día siguiente. Los que ya se enviaron no se repiten.

## Consentimiento

Meta exige que el alumno haya aceptado recibir mensajes del negocio. La casilla "Aceptó recibir recordatorios" está desmarcada por defecto y queda registrada con su fecha; sin ella el alumno nunca recibe avisos automáticos. El botón ☏ de cada fila abre el WhatsApp del celular con un mensaje armado, para escribirle a mano a cualquier alumno con la cuota vencida.
