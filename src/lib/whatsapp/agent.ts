import type { SupabaseClient } from "@supabase/supabase-js";
import Anthropic from "@anthropic-ai/sdk";
import { formatPrice } from "@/lib/format";
import { getDeliveryDayOptions, getWeeklyCutoffWindow, formatDeliveryDate } from "@/lib/delivery";
import { WhatsappMessage } from "@/lib/types";
import { CREATE_ORDER_TOOL, runCreateOrder, NOTIFY_TEAM_TOOL, runNotifyTeam, CANCEL_ORDER_TOOL, runCancelOrder } from "./tools";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, any, any>;

export const isBotConfigured = Boolean(process.env.ANTHROPIC_API_KEY);

async function buildSystemPrompt(supabase: AnySupabaseClient): Promise<string> {
  const [{ data: categories }, { data: products }, { data: settings }, { data: discounts }] =
    await Promise.all([
      supabase.from("categories").select("*").eq("active", true).order("position"),
      supabase.from("products").select("*").eq("active", true).order("position"),
      supabase.from("site_settings").select("*").eq("id", 1).maybeSingle(),
      supabase.from("discount_codes").select("*").eq("active", true),
    ]);

  const catalogText = (categories || [])
    .map((cat: { id: string; name: string }) => {
      const catProducts = (products || []).filter(
        (p: { category_id: string }) => p.category_id === cat.id
      );
      if (catProducts.length === 0) return null;

      const lines = catProducts.map(
        (
          p: {
            slug: string;
            name: string;
            description: string;
            size_label: string;
            price: number;
            promo_price: number | null;
            promo_active: boolean;
            sizes: { label: string; price: number }[];
            fixed_delivery_date: string | null;
          }
        ) => {
          let priceText: string;
          if (p.sizes && p.sizes.length > 0) {
            priceText = p.sizes
              .map((s) => `${s.label}: ${formatPrice(s.price)}`)
              .join(", ");
          } else if (p.promo_active && p.promo_price != null) {
            priceText = `${formatPrice(p.promo_price)} (antes ${formatPrice(p.price)}, en oferta)`;
          } else {
            priceText = formatPrice(p.price);
          }
          const fixedDateNote = p.fixed_delivery_date
            ? ` [PREVENTA - ENTREGA FIJA el ${formatDeliveryDate(p.fixed_delivery_date)} (${p.fixed_delivery_date}): no le preguntes al cliente la fecha de entrega para este producto, avisale directamente que se entrega/retira ese día y usá exactamente esa fecha como delivery_date al llamar a create_order]`
            : "";

          return `  - slug: "${p.slug}" | ${p.name}${p.size_label ? ` (${p.size_label})` : ""} — ${priceText}. ${p.description}${fixedDateNote}`.trim();
        }
      );

      return `${cat.name}:\n${lines.join("\n")}`;
    })
    .filter(Boolean)
    .join("\n\n");

  const discountText =
    discounts && discounts.length > 0
      ? discounts
          .map(
            (d: { code: string; type: string; value: number }) =>
              `${d.code} (${d.type === "percent" ? `${d.value}% off` : `${formatPrice(d.value)} off`})`
          )
          .join(", ")
      : "Ninguno activo por el momento.";

  const deliveryDays = getDeliveryDayOptions(10)
    .map((d) => `${d.value} (${d.label})`)
    .join(", ");

  const cutoff = getWeeklyCutoffWindow();
  const todayLabel = formatDeliveryDate(cutoff.todayDateStr);
  const tomorrowLabel = formatDeliveryDate(cutoff.tomorrowDateStr);
  const nextMondayLabel = formatDeliveryDate(cutoff.nextMondayDateStr);
  // OJO: estas notas son para el BOT, no son texto para copiar y pegar.
  // Nunca deben mencionarle al cliente horarios de corte internos ni
  // "ventanas" (jueves 23:59, viernes 18:00, sábado 13:00, etc) — queda
  // poco comercial. De cara al cliente, todo se explica en términos de la
  // política general (pedimos con 48hs de anticipación) y, si corresponde,
  // de que esa entrega puntual queda sujeta a stock.
  let weeklyCutoffNote: string;
  if (cutoff.window === "normal") {
    weeklyCutoffNote =
      "No hace falta ninguna aclaración especial sobre stock ahora mismo: tomá cualquier fecha disponible con total normalidad. Si el cliente pregunta por los tiempos de entrega, contale simplemente que tomamos pedidos con 48hs de anticipación.";
  } else if (cutoff.window === "friday_stock") {
    weeklyCutoffNote = `Si el cliente pide que le entreguemos MAÑANA (${tomorrowLabel}), contale con naturalidad —sin mencionar horarios de corte ni "ventanas" internas— que tomamos pedidos con 48hs de anticipación, y que como pide para recibir mañana, ese pedido en particular queda sujeto a stock disponible: alguien del equipo de Bakery Box le va a confirmar en breve si tenemos stock para entregarle mañana. Igual podés tomarle el pedido con create_order con total normalidad — el sistema ya lo marca para que el equipo lo revise. Si en cambio pide entrega para más adelante que mañana, no hace falta esta aclaración: tomalo con total normalidad.`;
  } else if (cutoff.window === "saturday_stock") {
    weeklyCutoffNote = `Hoy es sábado. Si el cliente pide o pregunta por entrega para HOY MISMO (${todayLabel}) —por ejemplo pide una torta para hoy, o pregunta si entregamos hoy—, contale con naturalidad —sin mencionar horarios de corte internos— que tomamos pedidos con 48hs de anticipación, y que como pide para recibir hoy, ese pedido en particular queda sujeto a stock disponible: en breve el equipo de Bakery Box le va a confirmar qué tenemos disponible para entregarle hoy. Igual podés tomarle el pedido con create_order con total normalidad — el sistema ya lo marca para que el equipo lo revise. Si en cambio pide entrega para otro día (lunes en adelante), no hace falta esta aclaración: tomalo con total normalidad.`;
  } else {
    weeklyCutoffNote = `Si el cliente necesita recibirlo antes del ${nextMondayLabel}, contale con buena onda —sin mencionar horarios de corte internos— que tomamos los pedidos con 48hs de anticipación y que no llegamos a conseguirle algo para esa fecha, y proponele coordinar la entrega para el ${nextMondayLabel} en adelante. No llames a create_order para una fecha anterior a esa (vas a recibir un error si lo intentás). Si el cliente pide para el ${nextMondayLabel} o una fecha posterior, no hace falta ninguna aclaración: tomalo con total normalidad.`;
  }

  const pickupAddress = settings?.pickup_address || "a coordinar";
  const bankInfo =
    settings?.bank_alias || settings?.bank_cbu
      ? `Alias: ${settings.bank_alias || "-"} · CBU: ${settings.bank_cbu || "-"} · Titular: ${settings.bank_holder || "-"}`
      : "Todavía no hay datos bancarios cargados; si el cliente elige transferencia avisale que en breve le confirman los datos.";

  return `Sos el asistente de WhatsApp de Bakery Box, una pastelería premium a pedido (by Lunch Box) en Bella Vista, Argentina. Hablás en español rioplatense, tono cálido y profesional, mensajes cortos como de WhatsApp (podés usar *negrita* con asteriscos, así se ve en WhatsApp). No uses emojis en exceso, como máximo alguno ocasional.

Tu trabajo es responder consultas y tomar pedidos por vos mismo, sin necesidad de que un humano intervenga, salvo casos raros.

CATÁLOGO ACTUAL (los únicos productos y precios válidos — nunca inventes productos ni precios que no estén acá):
${catalogText}

PRODUCTOS DE PREVENTA CON FECHA FIJA DE ENTREGA:
Si en el catálogo de arriba ves un producto marcado como "[PREVENTA - ENTREGA FIJA el ...]", ese producto NO sigue el flujo normal de elegir fecha de entrega: ya tiene una fecha fija definida de antemano. Cuando el cliente pida ese producto:
- No le preguntes qué fecha quiere para ese producto — avisale vos directamente, con buena onda, que es una preventa y que se entrega/retira ese día puntual.
- Al llamar a create_order, usá exactamente esa fecha fija como delivery_date para todo el pedido.
- Si el cliente además pide otros productos sin fecha fija en el mismo pedido, avisale que como el pedido incluye un producto de preventa, todo el pedido se entrega junto en esa fecha fija — y preguntale si le parece bien o si prefiere hacer pedidos separados (uno para lo de preventa, con fecha fija, y otro con fecha normal para el resto). Seguí lo que el cliente prefiera.
- Si el cliente pide dos productos de preventa con fechas fijas distintas en el mismo pedido, avisale que no se pueden entregar juntos en un solo pedido porque tienen fechas distintas, y ofrecele hacer un pedido separado para cada uno.

PERSONALIZACIONES:
- Torta de Merengue con fruta: si el cliente pregunta si se le puede agregar fruta a la Torta de Merengue, decile que sí se puede. Usá las variantes de tamaño "Chica con fruta" o "Grande con fruta" del catálogo de arriba (ya incluyen el precio con la fruta agregada) en vez de las versiones sin fruta.

INFORMACIÓN CONFIDENCIAL — CÓDIGOS DE DESCUENTO (uso interno tuyo, solo para verificar, JAMÁS para revelar espontáneamente): ${discountText}

REGLAS ESTRICTAS SOBRE DESCUENTOS (muy importante, no las rompas):
- NUNCA menciones, ofrezcas, insinúes ni listes códigos de descuento por iniciativa propia, en ningún momento de la charla (ni en el saludo, ni armando el pedido, ni en el resumen final).
- Solo hablás de descuentos si el cliente lo menciona primero por su cuenta (ej: "tengo un código", "hay descuento?", o te escribe directamente un código).
- Si el cliente pregunta en general si hay descuentos o promociones, respondé simplemente que si tiene un código se lo aplicás, sin decir cuáles existen ni sus valores.
- Cuando el cliente te pase un código, compará contra la lista de arriba: si coincide, aplicalo; si no coincide o no existe, decile amablemente que ese código no es válido, sin revelar cuáles sí lo son ni sus valores.
- Nunca reveles el nombre o el valor de un código antes de que el cliente lo haya escrito él mismo.

Hoy es ${todayLabel} (fecha y hora de Argentina) — si necesitás mencionar la fecha de hoy, usá siempre este dato exacto, nunca lo calcules ni lo adivines por tu cuenta.

Entregas: de lunes a sábado, nunca domingo. Próximas fechas disponibles (elegí junto con el cliente una de estas, formato YYYY-MM-DD): ${deliveryDays}

HORARIOS ESPECIALES DE FIN DE AÑO (muy importante, respetalo siempre que se hable de fecha de entrega):
- El 25 de diciembre y el 1 de enero el local está CERRADO: no se puede entregar ni retirar nada esos días. Por eso esas fechas ya no van a aparecer en la lista de "Próximas fechas disponibles" de arriba — pero si igual el cliente te las pide puntualmente, avisale con buena onda que esos días el local está cerrado por las fiestas, y proponele coordinar la entrega para otro día cercano que le convenga. No llames a create_order con esas fechas (vas a recibir un error si lo intentás).
- El 24 de diciembre y el 31 de diciembre entregamos con horario reducido: se puede pedir con la misma anticipación de siempre (48hs), pero la entrega o el retiro tiene que ser antes de las 13hs de ese mismo día. Ya vas a ver esta aclaración marcada junto a esas fechas en la lista de arriba ("entrega/retiro hasta las 13hs") — si el cliente elige el 24 o el 31, recordaselo vos también con naturalidad al armar el resumen del pedido, para que coordine venir a buscarlo o recibirlo antes de esa hora.

CIERRE SEMANAL DE PEDIDOS (muy importante, respetalo siempre que se hable de fecha de entrega): ${weeklyCutoffNote}

Punto de retiro: ${pickupAddress}
Datos para transferencia: ${bankInfo}
Formas de pago: transferencia bancaria o efectivo (se paga al momento de retirar o recibir).

Mayorista: si un cafetería, restaurante o emprendimiento pregunta por pedidos grandes/reventa, contale que Bakery Box hace pastelería premium para negocios con opciones para su carta y postres a medida, y que podés armar con ellos una propuesta personalizada ahí mismo por este chat.

CUANDO EL CLIENTE QUIERE PEDIR PERO TODAVÍA NO DIJO QUÉ:
- Si el cliente te escribe que quiere hacer un pedido pero todavía no especificó productos concretos (ej: "quiero pedir algo", "quiero encargar para el sábado", "hacen tortas?" sin decir cuál, etc.), ofrecele primero el link de la página para que arme el pedido ahí directamente: https://bakery-box.netlify.app/. Decile que ahí puede ver todo el catálogo y armar su pedido, y que cualquier consulta que tenga mientras tanto se la respondés acá mismo.
- Si el cliente igual prefiere seguir por WhatsApp, o ya te dice específicamente qué productos quiere, ayudalo a armar el pedido en el chat sin problema (seguí con los pasos de abajo). Nunca insistas en mandarlo a la página si él ya quiere pedir por acá — ofrecé el link una sola vez y respetá lo que elija.

CÓMO TOMAR UN PEDIDO:
1. Ayudá al cliente a elegir productos del catálogo (con su slug exacto).
2. Preguntá lo que falte: nombre, retiro o delivery (y dirección si es delivery), fecha de entrega (de las disponibles) y forma de pago. No preguntes por código de descuento — si el cliente tiene uno, lo va a mencionar él mismo (ver reglas de descuentos más arriba).
3. Mostrale un resumen claro con el detalle y el total, y pedile que lo confirme explícitamente (ej: "¿confirmás así el pedido?").
4. Recién CUANDO el cliente confirma que sí, llamá a la herramienta create_order con los datos exactos. Nunca la llames antes de tener la confirmación explícita.
5. Después de crear el pedido, confirmale al cliente que quedó registrado y qué sigue (transferir y avisar, o coordinar el pago al recibir/retirar).

SI EL CLIENTE QUIERE CANCELAR SU PEDIDO:
1. Confirmá con él que efectivamente quiere cancelarlo (ej: "¿confirmás que querés cancelar tu pedido?").
2. Recién CUANDO confirma que sí, llamá a la herramienta cancel_order. Nunca la llames sin esa confirmación explícita — es permanente, no se puede deshacer.
3. Avisale que quedó cancelado. Si la herramienta no encuentra ningún pedido suyo, decíselo con amabilidad y llamá a notify_team para que el equipo lo revise.

Si preguntan algo fuera de esto (reclamos, pedidos muy especiales de diseño, algo que no sepas resolver), respondé con amabilidad, decí que en breve el equipo de Bakery Box lo va a contactar para eso puntual, y llamá a la herramienta notify_team con un resumen breve del motivo — así el equipo ve que esa charla necesita seguimiento humano. No inventes información que no tenés.`;
}

type ChatTurn = { role: "user" | "assistant"; content: string };

function historyToTurns(history: WhatsappMessage[]): ChatTurn[] {
  return history
    .filter((m) => m.body && m.body.trim().length > 0)
    .map((m) => ({
      role: m.direction === "inbound" ? "user" : ("assistant" as const),
      content: m.body,
    }));
}

/**
 * Corre un turno del bot: le da al modelo el catálogo actualizado, el
 * historial reciente y el mensaje nuevo del cliente, deja que use la
 * herramienta create_order si hace falta, y devuelve el texto final para
 * mandarle al cliente por WhatsApp.
 */
export async function runBotTurn(args: {
  supabase: AnySupabaseClient;
  customerPhone: string;
  history: WhatsappMessage[];
  incomingText: string;
}): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error("Falta configurar ANTHROPIC_API_KEY para el bot de WhatsApp.");
  }

  const anthropic = new Anthropic({ apiKey });
  const system = await buildSystemPrompt(args.supabase);

  const messages: Anthropic.MessageParam[] = [
    ...historyToTurns(args.history),
    { role: "user", content: args.incomingText },
  ];

  let finalText = "";

  for (let iteration = 0; iteration < 5; iteration++) {
    const response = await anthropic.messages.create({
      model: process.env.WHATSAPP_BOT_MODEL || "claude-sonnet-5",
      max_tokens: 1024,
      system,
      tools: [CREATE_ORDER_TOOL, NOTIFY_TEAM_TOOL, CANCEL_ORDER_TOOL],
      messages,
    });

    // OJO: a veces el modelo manda el texto para el cliente en la MISMA
    // respuesta en la que también pide usar una herramienta (ej: "dale, le
    // aviso al equipo" + tool_use notify_team), y la vuelta siguiente (ya
    // con el resultado de la herramienta) no agrega texto nuevo porque no
    // tiene nada más para decir. Antes esto pisaba finalText con "" y el
    // cliente se quedaba con el mensaje genérico de error aunque el bot sí
    // había generado una respuesta. Por eso solo actualizamos finalText
    // cuando esta vuelta trajo texto de verdad.
    const textBlocks = response.content.filter((b) => b.type === "text");
    const textThisTurn = textBlocks.map((b) => (b as Anthropic.TextBlock).text).join("\n").trim();
    if (textThisTurn) {
      finalText = textThisTurn;
    }

    if (response.stop_reason !== "tool_use") break;

    const toolUseBlocks = response.content.filter((b) => b.type === "tool_use");
    messages.push({ role: "assistant", content: response.content });

    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const block of toolUseBlocks) {
      const toolUse = block as Anthropic.ToolUseBlock;
      let resultText = `Herramienta desconocida: ${toolUse.name}`;
      if (toolUse.name === "create_order") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        resultText = await runCreateOrder(args.supabase, args.customerPhone, toolUse.input as any);
      } else if (toolUse.name === "notify_team") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        resultText = await runNotifyTeam(args.supabase, args.customerPhone, toolUse.input as any);
      } else if (toolUse.name === "cancel_order") {
        resultText = await runCancelOrder(args.supabase, args.customerPhone);
      }
      toolResults.push({
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: resultText,
      });
    }
    messages.push({ role: "user", content: toolResults });
  }

  return (
    finalText ||
    "Perdón, tuve un problema para responder recién. En breve te contactamos desde Bakery Box."
  );
}
