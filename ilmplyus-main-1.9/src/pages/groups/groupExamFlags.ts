/**
 * Guruh imtihoni bo'limidagi backend tayyor bo'lmagan amallar (1.9, audit 3.14).
 *
 * `NEXT_STEP_READY` — «Keyingi bosqichga o'tkazish». Hozir u faqat BO'SH yangi guruh yaratadi: o'quvchilarni eski
 * guruhdan yangisiga o'tkazadigan endpoint yo'q (BACKEND-1.8.md, B-8). Shu sabab forma ochilmaydi. Backend
 * `POST /groups/{id}/students` (`student_ids` + `from_group_id`) ni qo'shgach `true` qilinadi va o'tkazish yoziladi.
 */
export const NEXT_STEP_READY = false;
