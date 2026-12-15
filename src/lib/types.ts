export type Category = {
  id: string;
  name: string;
  slug: string;
  position: number;
  active: boolean;
  created_at: string;
  image_url: string | null;
};

export type ProductSize = {
  label: string;
  price: number;
};

export type Product = {
  id: string;
  category_id: string | null;
  name: string;
  slug: string;
  description: string;
  size_label: string;
  price: number;
  promo_price: number | null;
  promo_active: boolean;
  fixed_delivery_date?: string | null;
  images: string[];
  sizes: ProductSize[];
  position: number;
  active: boolean;
  featured: boolean;
  created_at: string;
  updated_at: string;
};

export type ProductWithCategory = Product & {
  categories: Pick<Category, "id" | "name" | "slug"> | null;
};

export type SiteSettings = {
  id: number;
  store_name: string;
  whatsapp_number: string;
  bank_alias: string;
  bank_cbu: string;
  bank_holder: string;
  bank_extra_note: string;
  delivery_note: string;
  pickup_address: string;
  instagram_url: string;
  updated_at: string;
};

export type DeliveryMethod = "retiro" | "delivery";
export type PaymentMethod = "transferencia" | "efectivo";

export type OrderItem = {
  product_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  size_label: string;
};

export type Order = {
  id: string;
  created_at: string;
  customer_name: string;
  customer_phone: string;
  delivery_method: DeliveryMethod;
  address: string;
  payment_method: PaymentMethod;
  items: OrderItem[];
  total: number;
  status: "nuevo" | "confirmado" | "entregado" | "cancelado";
  notes: string;
  delivery_date: string | null;
  discount_code: string | null;
  discount_amount: number;
  paid: boolean;
  paid_at: string | null;
  awaiting_whatsapp_confirmation: boolean;
};

export type DiscountType = "percent" | "fixed";

export type DiscountCode = {
  id: string;
  code: string;
  type: DiscountType;
  value: number;
  active: boolean;
  created_at: string;
  customer_phone: string | null;
};

export type Customer = {
  id: string;
  name: string;
  phone: string;
  notes: string;
  created_at: string;
};

export type WhatsappSender = "customer" | "bot" | "admin";
export type WhatsappDirection = "inbound" | "outbound";

export type WhatsappConversation = {
  id: string;
  phone_number: string;
  customer_name: string;
  last_message_at: string;
  last_message_preview: string;
  bot_paused: boolean;
  unread_count: number;
  needs_attention: boolean;
  created_at: string;
  bot_processing: boolean;
  bot_processing_started_at: string | null;
};

export type WhatsappMessage = {
  id: string;
  conversation_id: string;
  direction: WhatsappDirection;
  sender: WhatsappSender;
  body: string;
  wa_message_id: string | null;
  media_path: string | null;
  media_type: string | null;
  created_at: string;
  // "sent" | "delivered" | "read" | "failed" | null (null = todavía no llegó
  // ningún estado de Meta, o es un mensaje entrante que no aplica).
  delivery_status: string | null;
  delivery_error: string | null;
  // wa_message_id del mensaje al que este responde "citando" (reply), si
  // corresponde — tanto si lo citó el cliente como si lo citó el admin.
  reply_to_wa_message_id: string | null;
};
