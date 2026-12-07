-- A category can drive only one neurocomment project, but a client often runs several; the extra ones are reported
-- under the client's category through this link without taking over its chats or keywords.
alter table neurocomment_campaigns add column if not exists report_category_id uuid references categories(id) on delete set null;
create index if not exists neurocomment_campaigns_report_category_idx on neurocomment_campaigns (report_category_id);
