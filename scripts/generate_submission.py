from __future__ import annotations

from pathlib import Path
from datetime import date
from reportlab.lib.colors import HexColor, black, white
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.platypus import BaseDocTemplate, Frame, PageBreak, Paragraph, Preformatted, Spacer
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output"
REPO = "https://github.com/dheeraj-juvvadi/jobyard-distributed-scheduler"

FILES = [
    "README.md", "package.json", "docker-compose.yml", ".env.example", "db/001_initial.sql",
    "apps/api/src/server.ts", "apps/api/src/lib/db.ts", "apps/api/src/lib/errors.ts",
    "apps/api/src/middleware/auth.ts", "apps/api/src/services/access.ts", "apps/api/src/services/retries.ts",
    "apps/api/src/routes/auth.ts", "apps/api/src/routes/projects.ts", "apps/api/src/routes/queues.ts",
    "apps/api/src/routes/jobs.ts", "apps/api/src/routes/workers.ts", "apps/api/tests/retries.test.ts",
    "apps/worker/src/index.ts", "apps/web/src/main.tsx", "apps/web/src/styles.css",
    "docs/architecture.md", "docs/api.md", "docs/design-decisions.md", "docs/verification.md"
]

def set_font(run, name="Calibri", size=11, color=None, bold=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:ascii"), name)
    run._element.rPr.rFonts.set(qn("w:hAnsi"), name)
    run.font.size = Pt(size)
    if color:
        run.font.color.rgb = RGBColor(*color)
    if bold is not None:
        run.bold = bold

def shade(cell, fill):
    props = cell._tc.get_or_add_tcPr()
    item = OxmlElement('w:shd')
    item.set(qn('w:fill'), fill)
    props.append(item)

def set_cell_margins(cell, top=80, start=120, bottom=80, end=120):
    tc = cell._tc
    tcPr = tc.get_or_add_tcPr()
    tcMar = tcPr.first_child_found_in('w:tcMar')
    if tcMar is None:
        tcMar = OxmlElement('w:tcMar')
        tcPr.append(tcMar)
    for side, value in {'top': top, 'start': start, 'bottom': bottom, 'end': end}.items():
        node = tcMar.find(qn(f'w:{side}'))
        if node is None:
            node = OxmlElement(f'w:{side}')
            tcMar.append(node)
        node.set(qn('w:w'), str(value))
        node.set(qn('w:type'), 'dxa')

def set_table_geometry(table, widths):
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    table.autofit = False
    table_pr = table._tbl.tblPr
    width = OxmlElement('w:tblW'); width.set(qn('w:w'), '9360'); width.set(qn('w:type'), 'dxa'); table_pr.append(width)
    indent = OxmlElement('w:tblInd'); indent.set(qn('w:w'), '120'); indent.set(qn('w:type'), 'dxa'); table_pr.append(indent)
    for row in table.rows:
        for cell, width in zip(row.cells, widths):
            cell.width = Inches(width / 1440)
            set_cell_margins(cell)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER

def add_bullet(doc, text):
    p = doc.add_paragraph(style='List Bullet')
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.line_spacing = 1.167
    set_font(p.add_run(text))

def add_code(doc, text):
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Inches(.22)
    p.paragraph_format.space_after = Pt(6)
    run = p.add_run(text)
    set_font(run, name='Courier New', size=8)

def make_docx():
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Inches(1); section.bottom_margin = Inches(1)
    section.left_margin = Inches(1); section.right_margin = Inches(1)
    section.header_distance = Inches(.492); section.footer_distance = Inches(.492)
    styles = doc.styles
    normal = styles['Normal']; normal.font.name = 'Calibri'; normal.font.size = Pt(11)
    normal.paragraph_format.space_after = Pt(6); normal.paragraph_format.line_spacing = 1.10
    for name, size, color, before, after in [('Heading 1', 16, (46,116,181),16,8), ('Heading 2',13,(46,116,181),12,6), ('Heading 3',12,(31,77,120),8,4)]:
        style = styles[name]; style.font.name = 'Calibri'; style.font.size = Pt(size); style.font.color.rgb = RGBColor(*color)
        style.paragraph_format.space_before = Pt(before); style.paragraph_format.space_after = Pt(after)
    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    set_font(header.add_run('Jobyard | Submission package'), size=9, color=(102,118,109))
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    set_font(footer.add_run('Distributed Job Scheduler'), size=9, color=(102,118,109))

    title = doc.add_paragraph(); title.paragraph_format.space_after = Pt(4)
    set_font(title.add_run('JOBYARD'), size=24, color=(11,37,69), bold=True)
    subtitle = doc.add_paragraph(); subtitle.paragraph_format.space_after = Pt(18)
    set_font(subtitle.add_run('Distributed Job Scheduler - Submission Package'), size=14, color=(75,89,83))
    meta = doc.add_paragraph(); meta.paragraph_format.space_after = Pt(18)
    set_font(meta.add_run(f'Prepared {date.today().isoformat()} | Repository: {REPO}'), size=10, color=(102,118,109))
    lead = doc.add_paragraph()
    set_font(lead.add_run('Executive summary. '), bold=True)
    set_font(lead.add_run('Jobyard is a production-inspired background job platform. It offers organization-scoped projects and queues, authenticated APIs, a PostgreSQL-backed worker, execution history, retry policies, recurring jobs, dead-letter handling, and a responsive monitoring dashboard.'))

    doc.add_heading('1. Requirement coverage', level=1)
    table = doc.add_table(rows=1, cols=2); table.style = 'Table Grid'; set_table_geometry(table, [2880, 6480])
    for cell, value in zip(table.rows[0].cells, ['Assignment requirement', 'Delivered implementation']):
        shade(cell, 'F2F4F7'); set_font(cell.paragraphs[0].add_run(value), bold=True)
    rows = [
        ('Auth and project management', 'JWT registration/login, organizations, membership-scoped projects.'),
        ('Queues', 'Priority, concurrency caps, pause/resume, retry-policy association, health overview.'),
        ('Job types', 'Immediate, delayed, cron-recurring, and batches of up to 500 jobs.'),
        ('Worker and lifecycle', 'Polling worker, transactional claims, heartbeat, graceful shutdown, queued to running to completed states.'),
        ('Reliability', 'Idempotency keys, stale-worker recovery, fixed/linear/exponential retry backoff, DLQ, logs, execution records.'),
        ('Dashboard', 'Responsive queue health and metrics view with ten-second polling.'),
        ('Documentation and tests', 'Setup, architecture and ER diagrams, API reference, decision rationale, and retry unit tests.')
    ]
    for left, right in rows:
        cells = table.add_row().cells
        for cell, value in zip(cells, [left, right]): set_font(cell.paragraphs[0].add_run(value))

    doc.add_heading('2. Architecture and concurrency', level=1)
    doc.add_paragraph('The API and worker share PostgreSQL as the source of truth. The API persists jobs and configuration; worker processes poll for eligible work. A worker selects a candidate with FOR UPDATE SKIP LOCKED and updates it to claimed inside the same transaction. Other workers skip the locked row instead of waiting, preventing duplicate concurrent execution.')
    add_bullet(doc, 'Queue concurrency is enforced inside the claim query by counting active claimed and running jobs for that queue.')
    add_bullet(doc, 'Worker heartbeats make stale-worker recovery measurable. Jobs assigned to a worker silent for 90 seconds are returned to the queue.')
    add_bullet(doc, 'Every attempt has a Job Execution record and structured job logs, including the error that triggered a retry or DLQ move.')
    doc.add_heading('Why at-least-once delivery?', level=2)
    doc.add_paragraph('A worker can successfully call an external service and crash before it records completion. Replaying that job is safer than losing it, but makes duplicate effects possible. Jobyard therefore uses at-least-once delivery and treats idempotency as a contract with producers and downstream handlers rather than making an unrealistic exactly-once promise.')

    doc.add_heading('3. Database design', level=1)
    doc.add_paragraph('The normalized schema separates configuration, current state, and immutable history. Organizations own projects; projects own queues and retry policies; queues own jobs; jobs own executions and logs. This removes duplicated queue configuration while preserving a full audit trail.')
    add_bullet(doc, 'The partial claimable_jobs index covers the worker hot path: queue, priority, run time, and creation time for queued or scheduled jobs.')
    add_bullet(doc, 'A partial unique index on queue plus idempotency key prevents accidental duplicate enqueue requests without blocking jobs that have no key.')
    add_bullet(doc, 'Ownership relations cascade on deletion. Historical worker references use SET NULL, so a removed worker does not erase execution evidence.')

    doc.add_heading('4. API and dashboard', level=1)
    doc.add_paragraph('The REST API validates request bodies with Zod, scopes all data through organization membership, and uses bounded pagination. Routes cover authentication, project and queue administration, retry policies, immediate/delayed/batch/recurring jobs, job retry, logs, and worker health.')
    add_code(doc, 'POST /v1/queues/:queueId/jobs  { payload, runAt?, idempotencyKey?, maxAttempts? }')
    add_code(doc, 'POST /v1/queues/:queueId/jobs/batch  { jobs: [...] }')
    add_code(doc, 'POST /v1/queues/:queueId/schedules  { cron, payload, nextRunAt }')
    doc.add_paragraph('The React dashboard uses polling rather than WebSockets. For operations views where ten-second freshness is adequate, it avoids permanent connection and fan-out complexity. WebSockets would be the right next step for live execution-log streaming or sub-second alerting.')

    doc.add_heading('5. Setup and verification', level=1)
    doc.add_paragraph('Copy .env.example to .env, start PostgreSQL with docker compose up -d, run npm install, then start the API, worker, and dashboard from separate terminals using npm run dev:api, npm run dev:worker, and npm run dev:web.')
    doc.add_paragraph('Verified in the build environment: API TypeScript build passed; worker TypeScript build passed; Vite production dashboard build passed; two retry-policy unit tests passed. The API health endpoint and dashboard server each returned HTTP 200. Docker and PostgreSQL were not available in the build environment, so the database-backed runtime integration test should be run locally with the provided compose configuration.')

    doc.add_heading('6. Submission inventory', level=1)
    inventory = [
        ('Repository', REPO), ('Source listing PDF', 'Source Code.pdf'), ('Architecture and ER diagrams', 'docs/architecture.md'), ('API documentation', 'docs/api.md'), ('Design decisions', 'docs/design-decisions.md'), ('Verification record', 'docs/verification.md')
    ]
    for label, value in inventory:
        p = doc.add_paragraph(); set_font(p.add_run(f'{label}: '), bold=True); set_font(p.add_run(value))
    doc.save(OUT / 'docx' / 'Jobyard_Submission_Package.docx')

def draw_pdf_header(canvas, doc):
    canvas.saveState(); canvas.setFillColor(HexColor('#0B2545')); canvas.setFont('Helvetica-Bold', 9)
    canvas.drawString(.65 * inch, 10.4 * inch, 'JOBYARD - SOURCE CODE')
    canvas.setFillColor(HexColor('#66766D')); canvas.setFont('Helvetica', 8)
    canvas.drawRightString(7.85 * inch, 10.4 * inch, f'Page {doc.page}')
    canvas.setStrokeColor(HexColor('#DCE2DC')); canvas.line(.65 * inch, 10.25 * inch, 7.85 * inch, 10.25 * inch); canvas.restoreState()

def make_pdf():
    page_width, page_height = letter
    frame = Frame(.65 * inch, .55 * inch, 7.2 * inch, 9.55 * inch, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    pdf = BaseDocTemplate(str(OUT / 'pdf' / 'Source Code.pdf'), pagesize=letter, leftMargin=.65*inch, rightMargin=.65*inch, topMargin=.75*inch, bottomMargin=.55*inch)
    pdf.addPageTemplates([__import__('reportlab.platypus', fromlist=['PageTemplate']).PageTemplate(id='main', frames=[frame], onPage=draw_pdf_header)])
    styles = getSampleStyleSheet()
    title = ParagraphStyle('TitleCode', parent=styles['Title'], fontName='Helvetica-Bold', fontSize=23, leading=28, textColor=HexColor('#0B2545'), spaceAfter=8)
    subtitle = ParagraphStyle('SubCode', parent=styles['Normal'], fontName='Helvetica', fontSize=10, leading=14, textColor=HexColor('#4B5953'), spaceAfter=18)
    heading = ParagraphStyle('File', parent=styles['Heading2'], fontName='Helvetica-Bold', fontSize=11, leading=14, textColor=HexColor('#1D6B4E'), spaceBefore=8, spaceAfter=5)
    code = ParagraphStyle('Code', fontName='Courier', fontSize=6.6, leading=8.3, textColor=black)
    story = [Paragraph('Source Code', title), Paragraph('Jobyard Distributed Job Scheduler', subtitle), Paragraph(f'Repository: {REPO}', subtitle), Paragraph('This appendix contains the implementation files and technical documentation submitted with the project. Generated source listings are line-wrapped only for page readability; the repository is the canonical copy.', styles['BodyText']), PageBreak()]
    max_chars = 104
    for rel in FILES:
        path = ROOT / rel
        if not path.exists(): continue
        story.append(Paragraph(rel.replace('&', '&amp;'), heading))
        text = path.read_text(encoding='utf-8').replace('\t', '  ').encode('ascii', 'replace').decode('ascii')
        lines = []
        for number, raw in enumerate(text.splitlines(), 1):
            prefix = f'{number:>4}  '
            chunks = [raw[i:i + max_chars - len(prefix)] for i in range(0, max(len(raw), 1), max_chars - len(prefix))] or ['']
            lines.append(prefix + chunks[0])
            lines.extend('      ' + chunk for chunk in chunks[1:])
        story.append(Preformatted('\n'.join(lines), code, maxLineLength=max_chars))
        story.append(Spacer(1, 8))
    pdf.build(story)

if __name__ == '__main__':
    make_docx(); make_pdf()
