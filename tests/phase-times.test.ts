import {expect, it} from 'vitest'
import {closePhaseTimes, dropOpenPhaseTimes, openPhaseTime} from '../apps/server/src/phaseTimes'
import type {TeamMember} from '../packages/shared/src/model'

it('accumulates repeated review visits, excluding pauses and unknown restart downtime',()=>{
  const record:Pick<TeamMember,'phaseTimes'> = {}
  openPhaseTime(record,'reviewing',100)
  openPhaseTime(record,'reviewing',150)
  openPhaseTime(record,'repairing',200)
  closePhaseTimes(record,300)
  openPhaseTime(record,'reviewing',1000)
  dropOpenPhaseTimes(record)
  openPhaseTime(record,'reviewing',9000)
  closePhaseTimes(record,9050)
  expect(record.phaseTimes).toEqual({reviewing:{elapsed:150},repairing:{elapsed:100}})
})
