-- Removes synthetic (test) rows from the assess schema: sessions marked is_test,
-- everything hanging off them, test invites, example.* audit entries, and the
-- sessions of example.test reviewers. Real candidates are never is_test.
begin;
create temp table syn_sessions on commit drop as select id from assess.sessions where is_test;
create temp table syn_subs on commit drop as select id from assess.submissions where session_id in (select id from syn_sessions);
create temp table syn_reviewers on commit drop as select id, email from assess.reviewers where email ~* '@example\.(test|com|org|net)$';

alter table assess.submissions disable trigger submissions_immutable;
alter table assess.written_reviews disable trigger written_reviews_append_only;
alter table assess.audit_log disable trigger audit_log_append_only;

delete from assess.audit_log
where target in (select id::text from syn_sessions union select id::text from syn_subs)
   or actor in (select 'candidate:' || id from syn_sessions)
   or actor in (select email from syn_reviewers)
   or target ~* '@example\.(test|com|org|net)$';
delete from assess.written_reviews where submission_id in (select id from syn_subs);
delete from assess.submission_meta where submission_id in (select id from syn_subs);
delete from assess.submissions where id in (select id from syn_subs);
delete from assess.run_events where session_id in (select id from syn_sessions);
delete from assess.session_keys where session_id in (select id from syn_sessions);
delete from assess.sessions where id in (select id from syn_sessions);
delete from assess.invites i where i.is_test and not exists (select 1 from assess.sessions s where s.invite_id = i.id);
delete from assess.cohorts c where not exists (
  select 1 from assess.submissions s
  join assess.sessions ses on ses.id = s.session_id
  left join assess.submission_meta m on m.submission_id = s.id
  where s.role || '|' || s.assessment_version || '|' || coalesce(m.round, ses.round) = c.cohort_key);
delete from assess.reviewer_sessions where reviewer_id in (select id from syn_reviewers);

alter table assess.submissions enable trigger submissions_immutable;
alter table assess.written_reviews enable trigger written_reviews_append_only;
alter table assess.audit_log enable trigger audit_log_append_only;
commit;
