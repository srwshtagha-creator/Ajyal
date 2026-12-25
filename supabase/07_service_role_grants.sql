-- 07: صلاحيات service_role (دالة رفيق على السيرفر).
-- دالة رفيق تقرأ ملف الطفل وتكتب الرسائل بمفتاح service_role. في هذا المشروع لم تكن لهذا الدور صلاحيات على الجداول،
-- فكانت الدالة ترجع not_found (404) لكل طفل. service_role لا يصل إلى المتصفح أبداً. آمن للتكرار.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
