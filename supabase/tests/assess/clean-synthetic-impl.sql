-- Removes synthetic (test) rows from the assess_impl schema (the Software
-- Implementation Specialist assessment): sessions marked is_test, everything
-- hanging off them, test invites and their audit entries. Real candidates are
-- never is_test. Reviewer sign-in sessions live in `assess`; clean-synthetic.sql
-- removes those of example.test reviewers.
begin;
create temp table syn_sessions on commit drop as select id from assess_impl.sessions where is_test;
create temp table syn_subs on commit drop as select id from assess_impl.submissions where session_id in (select id from syn_sessions);

alter table assess_impl.submissions disable trigger submissions_immutable;
alter table assess_impl.written_reviews disable trigger written_reviews_append_only;
alter table assess_impl.adjustments disable trigger adjustments_append_only;
alter table assess_impl.audit_log disable trigger audit_append_only;
alter table assess_impl.retake_grants disable trigger retake_grants_append_only;
set constraints assess_impl.impl_sessions_retake_grant_fk deferred;

delete from assess_impl.audit_log
where target in (select id::text from syn_sessions union select id::text from syn_subs)
   or actor in (select 'candidate:' || id from syn_sessions)
   or actor ~* '@example\.(test|com|org|net)$'
   or target ~* '@example\.(test|com|org|net)$';
delete from assess_impl.adjustments where submission_id in (select id from syn_subs);
delete from assess_impl.written_reviews where submission_id in (select id from syn_subs);
delete from assess_impl.submission_meta where submission_id in (select id from syn_subs);
delete from assess_impl.retake_grants where original_session_id in (select id from syn_sessions);
delete from assess_impl.submissions where id in (select id from syn_subs);
delete from assess_impl.run_events where session_id in (select id from syn_sessions);
delete from assess_impl.sim_events where session_id in (select id from syn_sessions);
delete from assess_impl.session_keys where session_id in (select id from syn_sessions);
delete from assess_impl.sessions where id in (select id from syn_sessions);
delete from assess_impl.invites i where i.is_test and not exists (select 1 from assess_impl.sessions s where s.invite_id = i.id);
set constraints assess_impl.impl_sessions_retake_grant_fk immediate;

alter table assess_impl.submissions enable trigger submissions_immutable;
alter table assess_impl.written_reviews enable trigger written_reviews_append_only;
alter table assess_impl.adjustments enable trigger adjustments_append_only;
alter table assess_impl.audit_log enable trigger audit_append_only;
alter table assess_impl.retake_grants enable trigger retake_grants_append_only;
commit;
