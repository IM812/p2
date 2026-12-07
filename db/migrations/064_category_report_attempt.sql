-- Отчёт категории считается отправленным только после успешной отправки; attempt_at не даёт двум воркерам слать его одновременно.
alter table category_reports add column if not exists attempt_at timestamptz;
