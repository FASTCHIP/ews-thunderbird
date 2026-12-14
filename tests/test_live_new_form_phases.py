"""Offline wiring checks for the new form phases (no Thunderbird, no network).

The live matrix must be able to reach the phases added with the "all day" form and
the planner day buttons. A phase that exists only in the AutoConfig is dead code, so
this test pins the runner sequence and the fixture capabilities the phases rely on.
"""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / 'tests' / 'xpi_live.py'
CFG = ROOT / 'tests' / 'meetings_live.cfg'
CHILD = ROOT / 'tests' / 'meetings_child.sys.mjs'


class NewFormPhaseWiring(unittest.TestCase):
    def setUp(self):
        self.runner = RUNNER.read_text(encoding='utf8')

    def test_flag_is_declared_and_gated(self):
        self.assertIn("--new-form-phases", self.runner)
        self.assertIn("check(not args.new_form_phases or args.meetings or args.planner", self.runner)

    def test_meetings_sequence_gets_all_day_create(self):
        line = next(l for l in self.runner.splitlines() if 'args.meetings and args.new_form_phases' in l)
        self.assertIn("'all-day-create'", line)
        self.assertNotIn("'day-step'", line)

    def test_planner_sequence_gets_day_step_after_planner_default(self):
        lines = self.runner.splitlines()
        planner_default = next(i for i, l in enumerate(lines) if l.strip().startswith("if args.planner:sequence=('seed','directory'"))
        day_step = next(i for i, l in enumerate(lines) if 'args.planner and args.new_form_phases' in l)
        self.assertGreater(day_step, planner_default, 'day-step wiring must run after the planner sequence is assigned')
        self.assertIn("('day-step',)", lines[day_step])

    def test_day_step_needs_the_planner_fixture(self):
        # The availability call used by planCheck is served only by the planner hook.
        fixture = (ROOT / 'tests' / 'meeting_fixture.py').read_text(encoding='utf8')
        self.assertIn("if ctx.get('planner') and op in ['ResolveNames','GetUserAvailability'", fixture)
        planner = (ROOT / 'tests' / 'planner_fixture.py').read_text(encoding='utf8')
        self.assertIn('GetUserAvailability', planner)
        self.assertIn("ctx['planner']=", self.runner)

    def test_phases_exist_in_actor(self):
        cfg = CFG.read_text(encoding='utf8')
        child = CHILD.read_text(encoding='utf8')
        for phase in ('all-day-create', 'day-step'):
            self.assertIn("phase==='%s'" % phase, cfg, phase)
        for handler in ('allDayState', 'dayStepState', 'dayStep', 'selectChange', 'stage'):
            self.assertIn("'%s'" % handler, child, handler)


if __name__ == '__main__':
    unittest.main()