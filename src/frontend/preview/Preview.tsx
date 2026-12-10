import { useState } from 'react'
import {
  Button,
  Drawer,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Segmented,
  Select,
  Switch,
  Table,
  Tooltip,
} from 'antd'
import '@/App.css'

import { Brand, Icon as I, SectionLabel } from '@/components/Brand'
import { iconUrl } from '@/components/icon-url'
import { ThemeToggleButton } from '@/components/ThemeToggleButton'
import { ThemeProvider } from '@/providers/AppProviders'
const platforms = {
  Google: 'google-color',
  GitHub: 'github',
  ChatGPT: 'openai',
  Microsoft: 'microsoft-color',
  Apple: 'apple',
  Claude: 'claude-color',
}
type Platform = keyof typeof platforms
const providers = Object.keys(platforms) as Platform[]
type Account = {
  id: number
  platform: Platform
  name: string
  login: string
  otp: boolean
  star: boolean
  date: string
}
const samples: Account[] = [
  ['Google', '个人邮箱', 'yo***@gmail.com', true, true],
  ['GitHub', '开发主账号', 'yo***dev', true, true],
  ['ChatGPT', 'ChatGPT Plus', 'yo***@gmail.com', false, false],
  ['Microsoft', '工作账号', 'wo***@outlook.com', true, false],
  ['Apple', '个人 Apple ID', 'yo***@icloud.com', true, true],
  ['Claude', 'Claude Pro', 'ai***@gmail.com', false, false],
  ['Google', '工作邮箱', 'wo***@gmail.com', true, false],
  ['GitHub', '开源项目', 'le***lab', false, false],
  ['Microsoft', '个人 Outlook', 'me***@outlook.com', true, false],
].map(([platform, name, login, otp, star], id) => ({
  id,
  platform: platform as Platform,
  name: String(name),
  login: String(login),
  otp: Boolean(otp),
  star: Boolean(star),
  date: '2026-11-' + (30 - id),
}))
function Login({ enter }: { enter: () => void }) {
  return (
    <main className="login">
      <section className="login-aside">
        <Brand />
        <div className="login-pitch">
          <h2>所有账号，一处管理</h2>
          <p>集中整理不同平台的账号、密码与双重验证。</p>
        </div>
      </section>
      <section className="login-main">
        <ThemeToggleButton className="floating-theme-toggle" />
        <div className="login-card">
          <div className="login-brand">
            <Brand />
          </div>
          <h1>欢迎回来</h1>
          <p className="login-lead">登录你的账号云</p>
          <Form layout="vertical" onFinish={enter} size="large">
            <Form.Item label="邮箱" htmlFor="demo-user">
              <Input
                id="demo-user"
                prefix={<I name="user" />}
                value="young@example.test"
                readOnly
              />
            </Form.Item>
            <Form.Item label="密码" htmlFor="demo-pass">
              <Input.Password
                id="demo-pass"
                prefix={<I name="lock-keyhole" />}
                value="preview-only"
                readOnly
                visibilityToggle={false}
              />
            </Form.Item>
            <Button block type="primary" htmlType="submit">
              登录
            </Button>
          </Form>
          <p className="login-lead">静态预览 · 已填入示例信息，直接登录即可体验</p>
        </div>
      </section>
    </main>
  )
}
function Logo({ platform }: { platform: Platform }) {
  return (
    <span className={'logo ' + platform}>
      <img src={iconUrl(platforms[platform])} alt="" />
    </span>
  )
}
function Status({ on }: { on: boolean }) {
  return (
    <span className={'status ' + (on ? 'on' : '')}>
      <I name={on ? 'shield-check' : 'shield-off'} />
      {on ? '已启用双重验证' : '未启用双重验证'}
    </span>
  )
}
function Accounts({ exit }: { exit: () => void }) {
  const [rows, setRows] = useState(samples),
    [scope, setScope] = useState('全部账号'),
    [query, setQuery] = useState(''),
    [view, setView] = useState('卡片'),
    [sort, setSort] = useState('recent'),
    [menu, setMenu] = useState(false),
    [detail, setDetail] = useState<Account | null>(null),
    [adding, setAdding] = useState(false)
  const matches = (a: Account, s: string) =>
    s === '全部账号' || (s === '星标账号' ? a.star : a.platform === s)
  const visible = rows.filter(
    (a) =>
      matches(a, scope) &&
      [a.name, a.platform, a.login].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  if (sort === 'name') visible.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  const choose = (s: string) => {
    setScope(s)
    setQuery('')
    setMenu(false)
  }
  const nav = (s: string, icon: React.ReactNode) => (
    <button type="button" key={s} aria-pressed={scope === s} onClick={() => choose(s)}>
      {icon}
      <span className="truncate">{s}</span>
      <small>{rows.filter((a) => matches(a, s)).length}</small>
    </button>
  )
  const renderSide = (includeBrand: boolean) => (
    <>
      {includeBrand && <Brand />}
      <nav className="side-nav" aria-label="账号分类">
        {nav('全部账号', <I name="grid-2x2" />)}
        {nav('星标账号', <I name="star" />)}
        <SectionLabel>所属平台</SectionLabel>
        {providers.map((p) => nav(p, <Logo platform={p} />))}
      </nav>
      <footer className="side-user">
        <span className="profile-trigger">
          <b aria-hidden>Y</b>
          <span className="truncate">Young</span>
        </span>
        <div className="side-user-actions">
          <ThemeToggleButton />
          <Tooltip title="退出登录">
            <Button type="text" aria-label="退出登录" icon={<I name="log-out" />} onClick={exit} />
          </Tooltip>
        </div>
      </footer>
    </>
  )
  const star = (a: Account) => (
    <Button
      type="text"
      aria-label={a.name + ' 星标'}
      aria-pressed={a.star}
      className={a.star ? 'gold' : 'muted'}
      icon={<I name={a.star ? 'star-filled' : 'star'} />}
      onClick={() => setRows(rows.map((r) => (r.id === a.id ? { ...r, star: !r.star } : r)))}
    />
  )
  const title = (a: Account) => (
    <button type="button" className="identity" onClick={() => setDetail(a)}>
      <Logo platform={a.platform} />
      <span>
        <strong>{a.name}</strong>
        <small>{a.platform}</small>
      </span>
    </button>
  )
  const more = (a: Account) => (
    <Dropdown
      trigger={['click']}
      menu={{ items: [{ key: 'detail', label: '查看详情', onClick: () => setDetail(a) }] }}
    >
      <Button type="text" aria-label={a.name + ' 更多操作'} icon={<I name="ellipsis" />} />
    </Dropdown>
  )
  return (
    <div className="shell">
      <aside className="sidebar">{renderSide(true)}</aside>
      <Drawer
        placement="left"
        size={280}
        title={<Brand />}
        rootClassName="side-drawer"
        open={menu}
        onClose={() => setMenu(false)}
        styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column' } }}
      >
        {renderSide(false)}
      </Drawer>
      <main className="content">
        <header className="page-header">
          <Button
            className="mobile"
            aria-label="打开导航菜单"
            icon={<I name="menu" />}
            onClick={() => setMenu(true)}
          />
          <h1 className="page-title truncate">{scope}</h1>
          {!!visible.length && <span className="page-count">{visible.length + ' 个账号'}</span>}
          <Button
            type="primary"
            className="add-account"
            aria-label="添加账号"
            icon={<I name="plus" />}
            onClick={() => setAdding(true)}
          >
            <span className="add-account-text">添加账号</span>
          </Button>
        </header>
        <div className="tools">
          <Input
            aria-label="搜索账号"
            allowClear
            prefix={<I name="search" />}
            placeholder="搜索账号名称、平台或登录名"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Select
            aria-label="排序"
            prefix={<I name="arrow-down-wide-narrow" />}
            value={sort}
            onChange={setSort}
            options={[
              { value: 'recent', label: '最近更新' },
              { value: 'name', label: '名称排序' },
            ]}
          />
          <Segmented
            aria-label="显示方式"
            value={view}
            onChange={(v) => setView(String(v))}
            options={['卡片', '表格'].map((v, i) => ({
              value: v,
              label: (
                <span title={v} aria-label={v}>
                  <I name={i ? 'table-2' : 'grid-2x2'} />
                  <span className="sr">{v}</span>
                </span>
              ),
            }))}
          />
        </div>
        {!visible.length ? (
          <Empty description="没有匹配的账号">
            <Button onClick={() => choose('全部账号')}>查看全部账号</Button>
          </Empty>
        ) : view === '卡片' ? (
          <section className="cards">
            {visible.map((a) => (
              <article
                key={a.id}
                className="account-card"
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest('button, a, [role="menu"]')) return
                  if (window.getSelection?.()?.toString()) return
                  setDetail(a)
                }}
              >
                <div className="card-head">
                  {title(a)}
                  {star(a)}
                </div>
                <p className="card-login">
                  <I name="user" />
                  <span className="truncate">{a.login}</span>
                </p>
                <div className="card-foot">
                  <Status on={a.otp} />
                  {more(a)}
                </div>
              </article>
            ))}
          </section>
        ) : (
          <Table
            rowKey="id"
            dataSource={visible}
            pagination={false}
            scroll={{ x: 760 }}
            onRow={(a) => ({
              className: 'table-row-clickable',
              onClick: (event) => {
                if ((event.target as HTMLElement).closest('button, a, [role="menu"]')) return
                if (window.getSelection?.()?.toString()) return
                setDetail(a)
              },
            })}
            columns={[
              { title: '账号', render: (_, a) => title(a) },
              { title: '登录名', dataIndex: 'login' },
              { title: '双重验证', render: (_, a) => <Status on={a.otp} /> },
              { title: '更新日期', dataIndex: 'date' },
              {
                title: '操作',
                render: (_, a) => (
                  <>
                    {star(a)}
                    {more(a)}
                  </>
                ),
              },
            ]}
          />
        )}
      </main>
      <Modal open={!!detail} title="账号详情" footer={null} onCancel={() => setDetail(null)}>
        {detail && (
          <>
            <h3>
              {detail.name} · {detail.platform}
            </h3>
            <p>登录名 {detail.login}</p>
            <Status on={detail.otp} />
            <p>更新于 {detail.date}</p>
          </>
        )}
      </Modal>
      <Modal
        open={adding}
        destroyOnHidden
        title="添加示例账号"
        footer={null}
        onCancel={() => setAdding(false)}
      >
        <p>仅供预览，请勿输入真实账号。刷新后恢复示例数据。</p>
        <Form
          layout="vertical"
          initialValues={{ platform: providers.find((p) => p === scope) ?? 'Google', otp: false }}
          onFinish={(v) => {
            setRows([
              {
                ...v,
                id: rows.length,
                login: 'de***@example.com',
                star: false,
                date: new Date().toLocaleDateString('sv-SE'),
              },
              ...rows,
            ])
            choose('全部账号')
            setAdding(false)
          }}
        >
          <Form.Item name="platform" label="所属平台">
            <Select options={providers.map((value) => ({ value }))} />
          </Form.Item>
          <Form.Item
            name="name"
            label="显示名称"
            rules={[{ required: true, whitespace: true, message: '请输入显示名称' }]}
          >
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item name="otp" label="模拟双重验证状态" valuePropName="checked">
            <Switch />
          </Form.Item>
          <div className="modal-footer-actions">
            <Button onClick={() => setAdding(false)}>取消</Button>
            <Button type="primary" htmlType="submit">
              添加
            </Button>
          </div>
        </Form>
      </Modal>
    </div>
  )
}
export function Preview() {
  const [inside, setInside] = useState(false)
  return (
    <ThemeProvider>
      {inside ? (
        <Accounts exit={() => setInside(false)} />
      ) : (
        <Login enter={() => setInside(true)} />
      )}
    </ThemeProvider>
  )
}
