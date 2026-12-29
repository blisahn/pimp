import { useSettings } from "@/lib/settings";
import type { ChatFailure, ChatNotice, ChatStep } from "@/lib/chat";
import { tr } from "@/lib/i18n/tr";
import { en } from "@/lib/i18n/en";
import { isMac } from "@/lib/platform";

export { backendNames as names } from "@/lib/chat";

type Pair = [string, string];
export const failures: Record<ChatFailure, Pair> = {
  interrupted: ["Yanıt kesildi. Tekrar denemeden önce değişiklikleri kontrol et.", "Interrupted. Check changes before retrying."],
  cancelled: ["Yanıt durduruldu. Yapılan değişiklikleri kontrol et.", "Stopped. Check any changes already made."],
  missing: ["Program bulunamadı. Kurulumu kontrol et.", "Program missing. Check the installation."],
  too_old: ["Sürüm eski. Güncelle.", "Version too old. Update it."],
  timeout: ["Yanıt gecikti. Tekrar dene.", "Timed out. Try again."],
  protocol: ["Yanıt okunamadı. Güncellemeleri kontrol et.", "Unreadable response. Check for updates."],
  unsafe: ["Program güvenli başlatılamadı. Ayarlarını kontrol et.", "Could not start safely. Check program settings."],
  program: ["Program kapandı. Tekrar dene.", "Program exited. Try again."],
  lost_session: ["Oturum kayboldu. Yeni sohbet başlat.", "Session lost. Start a new chat."],
  storage: ["Sohbet kaydedilemedi. Disk alanını kontrol et.", "Could not save chat. Check disk space."],
  not_signed_in: ["Oturum açman gerekiyor.", "Sign in to continue."],
  no_key: ["API anahtarı ekle.", "Add an API key."],
  key_rejected: ["Anahtar reddedildi. Anahtarı değiştir.", "Key rejected. Replace it."],
  no_credit: ["Bakiye yetersiz. Hesabını kontrol et.", "Insufficient credit. Check your account."],
  usage_limit: ["Aboneliğinin kullanım sınırı doldu. Sonra dene ya da başka bir model veya asistan seç.", "Your plan's usage limit is reached. Try later or choose another model or assistant."],
  rate_limited: ["İstek sınırına ulaşıldı. Biraz bekle.", "Request limit reached. Wait a moment."],
  provider_unreachable: ["Sağlayıcıya ulaşılamadı. Bağlantını kontrol et.", "Provider unreachable. Check your connection."],
  provider_overloaded: ["Sağlayıcı yoğun. Biraz sonra dene.", "Provider busy. Try later."],
  refused: ["İstek reddedildi. Farklı bir şekilde sor.", "Request declined. Try rephrasing."],
  answer_cut_off: ["Yanıt yarıda kaldı. Devam etmesini iste.", "Answer cut short. Ask to continue."],
  context_window_exceeded: ["Sohbet çok uzun. Yeni sohbet başlat.", "Conversation too long. Start a new chat."],
  unknown_stop_reason: ["Yanıt beklenmedik şekilde durdu. Tekrar dene.", "Answer stopped unexpectedly. Try again."],
  too_many_steps: ["Adım sınırına ulaşıldı. İşi küçük parçalara böl.", "Step limit reached. Split the request."],
  keyring_unavailable: isMac()
    ? ["Oturum açma anahtar zincirinin kilidini açıp tekrar dene.", "Unlock the login Keychain and retry."]
    : ["Sistem anahtarlığını açıp tekrar dene.", "Unlock the system keyring and retry."],
  invalid_key: ["Anahtar geçersiz. Doğru kopyalandığını kontrol et.", "Invalid key. Check the pasted value."],
  encrypted_reasoning_rejected: ["Önceki oturum kabul edilmedi. Yeni sohbet başlat.", "Previous session rejected. Start a new chat."],
  empty_answer: ["Yanıt boş geldi. Tekrar dene.", "Empty answer. Try again."],
  model_unavailable: ["Bu model kullanılamıyor. Başka bir model seç.", "This model is not available. Choose another one."],
  file_rejected: [tr.chatFiles.rejected, en.chatFiles.rejected],
};
export const sendFailures: Partial<Record<string, Pair>> = {
  chat_busy: ["Başka bir yanıt bekleniyor.", "Another reply is pending."],
  chat_not_found: ["Sohbet bulunamadı.", "Chat not found."],
  chat_damaged: ["Sohbet hasarlı.", "Chat is damaged."],
  chat_storage: failures.storage,
};
export const notices: Record<ChatNotice, Pair> = {
  history_shortened: ["Eski mesajların bir kısmı gönderilmedi.", "Some older messages were omitted."],
  session_lost: ["Önceki oturum kayboldu.", "Previous session lost."],
  retrying: ["Tekrar deniyor.", "Retrying."],
  compacted: ["Eski mesajlar özetlendi.", "Older messages summarized."],
  api_session_restarted: ["API oturumu yeniden başladı.", "API session restarted."],
  pdf_pictures_omitted: [tr.chatFiles.omitted, en.chatFiles.omitted],
  earlier_files_rejected: [tr.chatFiles.earlierRejected, en.chatFiles.earlierRejected],
};

type Labels = [Pair, Pair, Pair];
const steps = new Map<string, Labels>([
  ["overview", [["Genel durumu okudu", "Reviewed the overview"], ["Genel durumu okuyor", "Reading the overview"], ["Genel durumu okuyamadı", "Could not read the overview"]]],
  ["get_project", [["Projeyi okudu", "Read the project"], ["Projeyi okuyor", "Reading the project"], ["Projeyi okuyamadı", "Could not read the project"]]],
  ["list_tasks", [["Görevleri listeledi", "Listed tasks"], ["Görevleri listeliyor", "Listing tasks"], ["Görevleri listeleyemedi", "Could not list tasks"]]],
  ["search", [["Kayıtlarda aradı", "Searched records"], ["Kayıtlarda arıyor", "Searching records"], ["Kayıtlarda arayamadı", "Could not search records"]]],
  ["create_area", [["Alanı oluşturdu", "Created the area"], ["Alanı oluşturuyor", "Creating the area"], ["Alanı oluşturamadı", "Could not create the area"]]],
  ["save_project", [["Projeyi kaydetti", "Saved the project"], ["Projeyi kaydediyor", "Saving the project"], ["Projeyi kaydedemedi", "Could not save the project"]]],
  ["save_task", [["Görevi kaydetti", "Saved the task"], ["Görevi kaydediyor", "Saving the task"], ["Görevi kaydedemedi", "Could not save the task"]]],
  ["save_deadline", [["Son tarihi kaydetti", "Saved the deadline"], ["Son tarihi kaydediyor", "Saving the deadline"], ["Son tarihi kaydedemedi", "Could not save the deadline"]]],
  ["save_link", [["Bağlantıyı kaydetti", "Saved the link"], ["Bağlantıyı kaydediyor", "Saving the link"], ["Bağlantıyı kaydedemedi", "Could not save the link"]]],
  ["WebSearch", [["Web'de aradı", "Searched the web"], ["Web'de arıyor", "Searching the web"], ["Web'de arayamadı", "Could not search the web"]]],
]);
const generic: Labels = [["Bir adım tamamladı", "Completed a step"], ["Çalışıyor…", "Working…"], ["Adım başarısız", "Step failed"]];

export function stepLabel(tool: string, state: ChatStep["state"]): Pair {
  const labels = steps.get(tool.replace(/^mcp__pimp__/, "").replace(/^web_search$/, "WebSearch")) ?? generic;
  return labels[state === "finished" ? 0 : state === "running" ? 1 : 2];
}

export function useWords() {
  const { settings } = useSettings();
  return (tr: string, en: string) => settings.language === "tr" ? tr : en;
}
