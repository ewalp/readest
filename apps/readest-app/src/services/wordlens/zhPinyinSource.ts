import { customPinyin, pinyin } from 'pinyin-pro';
import { streamText, type LanguageModel } from 'ai';
import { isDifficult } from './difficulty';
import type { GlossEntry, GlossOccurrence, GlossSource } from './types';

export interface ZhOverrideEntry {
  pinyin?: string;
  gloss?: string;
  /** Optional 3-10 char surrounding snippet from the text to disambiguate polyphones (e.g. "漫不省究"). */
  context?: string;
}

export interface PersistedAiOverride {
  word: string;
  pinyin?: string;
  gloss?: string;
  context?: string;
}

const AI_OVERRIDE_STORAGE_PREFIX = 'readest-wordlens-ai-v1:';

/**
 * Authoritative Classical Chinese (古文言文/四书五经/传习录/史记/统编教材古诗文) polyphone dictionary.
 * Reference standards:
 * - 教育部《普通话异读词审音表》 & 《现代汉语词典》（第7版）
 * - 商务印书馆《古汉语常用字字典》（第5版） & 王力《古代汉语》
 * - 统编版初高中语文教材文言文注音规范
 *
 * Every entry here contains a high-risk Classical Chinese polyphone, 破读 (semantic/grammatical tone shift),
 * 通假字 (phonetic loan), or ancient proper noun/official title, so it receives an elevated difficulty
 * rank (>= 25000) ensuring students see accurate annotations at all proficiency levels (A1–C2).
 */
export const CLASSICAL_POLYPHONE_DICT: Record<string, string> = {
  // 1. 【省】 xǐng（察看、审察、反省、醒悟、问候探视）vs shěng（减省、官署）
  漫不省究: 'màn bù xǐng jiū',
  省察克治: 'xǐng chá kè zhì',
  痛自省责: 'tòng zì xǐng zé',
  随事省察: 'suí shì xǐng chá',
  不自省察: 'bù zì xǐng chá',
  反躬自省: 'fǎn gōng zì xǐng',
  吾日三省: 'wú rì sān xǐng',
  三省吾身: 'sān xǐng wú shēn',
  日三省: 'rì sān xǐng',
  三省: 'sān xǐng',
  发人深省: 'fā rén shēn xǐng',
  不省人事: 'bù xǐng rén shì',
  不省所谓: 'bù xǐng suǒ wèi',
  不省所措: 'bù xǐng suǒ cuò',
  懵然不省: 'měng rán bù xǐng',
  置而不省: 'zhì ér bù xǐng',
  略不加省: 'lüè bù jiā xǐng',
  晨昏定省: 'chén hūn dìng xǐng',
  昏定晨省: 'hūn dìng chén xǐng',
  温凊定省: 'wēn qìng dìng xǐng',
  退而省其私: 'tuì ér xǐng qí sī',
  省括于度: 'xǐng kuò yú dù',
  省究: 'xǐng jiū',
  省察: 'xǐng chá',
  省悟: 'xǐng wù',
  省觉: 'xǐng jué',
  省视: 'xǐng shì',
  省问: 'xǐng wèn',
  省亲: 'xǐng qīn',
  省躬: 'xǐng gōng',
  省己: 'xǐng jǐ',
  省身: 'xǐng shēn',
  省思: 'xǐng sī',
  省克: 'xǐng kè',
  省治: 'xǐng zhì',
  省愆: 'xǐng qiān',
  省过: 'xǐng guò',
  省改: 'xǐng gǎi',
  省戒: 'xǐng jiè',
  省惕: 'xǐng tì',
  省墓: 'xǐng mù',
  内省: 'nèi xǐng',
  自省: 'zì xǐng',
  反省: 'fǎn xǐng',
  深省: 'shēn xǐng',
  猛省: 'měng xǐng',
  警省: 'jǐng xǐng',
  定省: 'dìng xǐng',
  不省: 'bù xǐng',
  未省: 'wèi xǐng',
  弗省: 'fú xǐng',
  中书省: 'zhōng shū shěng',
  尚书省: 'shàng shū shěng',
  门下省: 'mén xià shěng',
  省刑罚: 'shěng xíng fá',

  // 2. 【少】 shào（年少、年轻、副职古官名）vs shǎo（多少）
  人见其少时: 'rén jiàn qí shào shí',
  少不更事: 'shào bù gēng shì',
  少长咸集: 'shào zhǎng xián jí',
  男女老少: 'nán nǚ lǎo shào',
  少有大志: 'shào yǒu dà zhì',
  少好学: 'shào hào xué',
  吾少也贱: 'wú shào yě jiàn',
  少时: 'shào shí',
  少年: 'shào nián',
  少壮: 'shào zhuàng',
  少小: 'shào xiǎo',
  少长: 'shào zhǎng',
  老少: 'lǎo shào',
  年少: 'nián shào',
  少艾: 'shào ài',
  少孤: 'shào gū',
  少傅: 'shào fù',
  少保: 'shào bǎo',
  少师: 'shào shī',
  少宰: 'shào zǎi',
  少卿: 'shào qīng',
  少府: 'shào fǔ',

  // 3. 【好】 hào（喜爱）& 【恶】 wù（憎恶）/ wū（何、安、叹词）
  如恶恶臭: 'rú wù è xiù',
  如好好色: 'rú hào hǎo sè',
  羞恶之心: 'xiū wù zhī xīn',
  敏而好学: 'mǐn ér hào xué',
  好逸恶劳: 'hào yì wù láo',
  好高骛远: 'hào gāo wù yuǎn',
  好大喜功: 'hào dà xǐ gōng',
  好为人师: 'hào wéi rén shī',
  乐善好施: 'lè shàn hào shī',
  叶公好龙: 'yè gōng hào lóng',
  投其所好: 'tóu qí suǒ hào',
  深恶痛绝: 'shēn wù tòng jué',
  恶不仁者: 'wù bù rén zhě',
  恶不仁: 'wù bù rén',
  好之者: 'hào zhī zhě',
  恶紫之夺朱: 'wù zǐ zhī duó zhū',
  好恶: 'hào wù',
  羞恶: 'xiū wù',
  厌恶: 'yàn wù',
  憎恶: 'zēng wù',
  可恶: 'kě wù',
  所恶: 'suǒ wù',
  好学: 'hào xué',
  好古: 'hào gǔ',
  好善: 'hào shàn',
  好德: 'hào dé',
  好仁: 'hào rén',
  好礼: 'hào lǐ',
  好义: 'hào yì',
  好勇: 'hào yǒng',
  好问: 'hào wèn',
  好察: 'hào chá',
  好辩: 'hào biàn',
  好名: 'hào míng',
  好利: 'hào lì',
  好色: 'hào sè',
  好货: 'hào huò',
  好胜: 'hào shèng',
  所好: 'suǒ hào',
  嗜好: 'shì hào',
  癖好: 'pǐ hào',
  恶乎: 'wū hū',
  恶能: 'wū néng',
  恶得: 'wū dé',
  恶可: 'wū kě',

  // 4. 【乐】 yào / yuè / lè & 【知】 zhì（通「智」）& 【说】 yuè（通「悦」）
  知者乐水: 'zhì zhě yào shuǐ',
  智者乐水: 'zhì zhě yào shuǐ',
  仁者乐山: 'rén zhě yào shān',
  乐山乐水: 'yào shān yào shuǐ',
  知者不惑: 'zhì zhě bù huò',
  仁义礼知: 'rén yì lǐ zhì',
  好学近乎知: 'hào xué jìn hū zhì',
  不亦说乎: 'bù yì yuè hū',
  不亦乐乎: 'bù yì lè hū',
  安贫乐道: 'ān pín lè dào',
  钧天广乐: 'jūn tiān guǎng yuè',
  礼乐: 'lǐ yuè',
  雅乐: 'yǎ yuè',
  乐府: 'yuè fǔ',
  乐律: 'yuè lǜ',
  乐经: 'yuè jīng',
  乐记: 'yuè jì',
  乐正: 'yuè zhèng',
  奏乐: 'zòu yuè',
  作乐: 'zuò yuè',
  寻欢作乐: 'xún huān zuò lè',
  秦伯说: 'qín bó yuè',
  秦王说: 'qín wáng yuè',
  桓侯不说: 'huán hóu bù yuè',
  公输盘不说: 'gōng shū bān bù yuè',
  游说: 'yóu shuì',

  // 5. 【王阳明《传习录》/四书五经高频通假、破读与专名】
  孝弟: 'xiào tì',
  孝悌: 'xiào tì',
  恺悌: 'kǎi tì',
  乡原: 'xiāng yuàn',
  乡愿: 'xiāng yuàn',
  句读: 'jù dòu',
  六艺经传: 'liù yì jīng zhuàn',
  经传: 'jīng zhuàn',
  传记: 'zhuàn jì',
  列传: 'liè zhuàn',
  左传: 'zuǒ zhuàn',
  公羊传: 'gōng yáng zhuàn',
  谷梁传: 'gǔ liáng zhuàn',
  易传: 'yì zhuàn',
  传舍: 'zhuàn shè',
  传车: 'zhuàn chē',
  曾参: 'zēng shēn',
  参差: 'cēn cī',
  一暴十寒: 'yī pù shí hán',
  一日暴之: 'yī rì pù zhī',
  稽首: 'qǐ shǒu',
  会稽: 'kuài jī',
  稽山: 'jī shān',
  滑稽: 'gǔ jī',
  切磋琢磨: 'qiē cuō zhuó mó',
  当头棒喝: 'dāng tóu bàng hè',
  棒喝: 'bàng hè',
  桎梏: 'zhì gù',
  梏亡: 'gù wáng',
  唯之与阿: 'wěi zhī yǔ ē',
  阿谀: 'ē yú',
  刚直不阿: 'gāng zhí bù ē',
  臧否: 'zāng pǐ',
  陟罚臧否: 'zhì fá zāng pǐ',
  否泰: 'pǐ tài',
  否极泰来: 'pǐ jí tài lái',
  躯壳: 'qū qiào',
  默坐澄心: 'mò zuò chéng xīn',
  澄心: 'chéng xīn',
  着实: 'zhuó shí',
  着落: 'zhuó luò',
  执着: 'zhí zhuó',
  倚着: 'yǐ zhuó',
  粘着: 'nián zhuó',
  着意: 'zhuó yì',
  着力: 'zhuó lì',
  切己: 'qiè jǐ',
  间断: 'jiàn duàn',
  博闻强识: 'bó wén qiáng zhì',
  默而识之: 'mò ér zhì zhī',
  法家拂士: 'fǎ jiā bì shì',
  曾益: 'zēng yì',
  曾不能: 'zēng bù néng',
  曾不若: 'zēng bù ruò',
  日知其所亡: 'rì zhī qí suǒ wú',
  亡以应: 'wú yǐ yìng',
  诲女知之乎: 'huì rǔ zhī zhī hū',
  其真无马邪: 'qí zhēn wú mǎ yé',
  其正色邪: 'qí zhèng sè yé',
  是邪非邪: 'shì yé fēi yé',
  赋比兴: 'fù bǐ xìng',
  比兴: 'bǐ xìng',
  玩物丧志: 'wán wù sàng zhì',
  得丧: 'dé sàng',
  王侯将相宁有种乎: 'wáng hóu jiàng xiàng nìng yǒu zhǒng hū',

  // 6. 【大夫】古代官职读 dà fū（严格区分现代医生 dài fu）
  士大夫: 'shì dà fū',
  卿大夫: 'qīng dà fū',
  御史大夫: 'yù shǐ dà fū',
  谏议大夫: 'jiàn yì dà fū',
  光禄大夫: 'guāng lù dà fū',
  古之大夫: 'gǔ zhī dà fū',
  上大夫: 'shàng dà fū',
  中大夫: 'zhōng dà fū',
  下大夫: 'xià dà fū',
  看大夫: 'kàn dài fu',

  // 7. 【中】 zhòng（合乎、切中、命中）& 【长】 zhǎng & 【冠】 guàn/guān & 【乘】 shèng
  发而皆中节: 'fā ér jiē zhòng jié',
  中规中矩: 'zhòng guī zhòng jǔ',
  木直中绳: 'mù zhí zhòng shéng',
  莫不中音: 'mò bù zhòng yīn',
  一语中的: 'yī yǔ zhòng dì',
  正中下怀: 'zhèng zhòng xià huái',
  中节: 'zhòng jié',
  中肯: 'zhòng kěn',
  中绳: 'zhòng shéng',
  中矩: 'zhòng jǔ',
  教学相长: 'jiào xué xiāng zhǎng',
  草长莺飞: 'cǎo zhǎng yīng fēi',
  拔苗助长: 'bá miáo zhù zhǎng',
  揠苗助长: 'yà miáo zhù zhǎng',
  长者: 'zhǎng zhě',
  长幼: 'zhǎng yòu',
  尊长: 'zūn zhǎng',
  师长: 'shī zhǎng',
  兄长: 'xiōng zhǎng',
  年长: 'nián zhǎng',
  消长: 'xiāo zhǎng',
  沐猴而冠: 'mù hóu ér guàn',
  勇冠三军: 'yǒng guàn sān jūn',
  冠者: 'guàn zhě',
  弱冠: 'ruò guàn',
  冠礼: 'guàn lǐ',
  加冠: 'jiā guàn',
  及冠: 'jí guàn',
  怒发冲冠: 'nù fà chōng guān',
  弹冠相庆: 'tán guān xiāng qìng',
  峨冠博带: 'é guān bó dài',
  衣冠: 'yī guān',
  冠冕: 'guān miǎn',
  冠盖: 'guān gài',
  千乘之国: 'qiān shèng zhī guó',
  万乘之君: 'wàn shèng zhī jūn',
  千乘: 'qiān shèng',
  万乘: 'wàn shèng',
  百乘: 'bǎi shèng',
  史乘: 'shǐ shèng',

  // 8. 【度】 duó & 【数】 shuò / cù / shǔ & 【朝】 cháo / zhāo & 【间】 jiàn
  度长絜大: 'duó cháng xié dà',
  度德量力: 'duó dé liàng lì',
  以己度人: 'yǐ jǐ duó rén',
  度义而后动: 'duó yì ér hòu dòng',
  予忖度之: 'yú cǔn duó zhī',
  揣度: 'chuǎi duó',
  忖度: 'cǔn duó',
  审度: 'shěn duó',
  测度: 'cè duó',
  臆度: 'yì duó',
  数罟不入洿池: 'cù gǔ bù rù wū chí',
  数罟: 'cù gǔ',
  数见不鲜: 'shuò jiàn bù xiān',
  范增数目项王: 'fàn zēng shuò mù xiàng wáng',
  不可胜数: 'bù kě shèng shǔ',
  数见: 'shuò jiàn',
  频数: 'pín shuò',
  数谏: 'shuò jiàn',
  朝乾夕惕: 'zhāo qián xī tì',
  朝闻道: 'zhāo wén dào',
  朝令夕改: 'zhāo lìng xī gǎi',
  朝不保夕: 'zhāo bù bǎo xī',
  一朝一夕: 'yī zhāo yī xī',
  朝夕: 'zhāo xī',
  朝暮: 'zhāo mù',
  一朝: 'yī zhāo',
  今朝: 'jīn zhāo',
  朝廷: 'cháo tíng',
  朝觐: 'cháo jìn',
  朝见: 'cháo jiàn',
  朝政: 'cháo zhèng',
  入朝: 'rù cháo',
  临朝: 'lín cháo',
  道芷阳间行: 'dào zhǐ yáng jiàn xíng',
  又何间焉: 'yòu hé jiàn yān',
  时时而间进: 'shí shí ér jiàn jìn',
  彼节者有间: 'bǐ jié zhě yǒu jiàn',
  间不容发: 'jiàn bù róng fà',
  间行: 'jiàn xíng',
  间道: 'jiàn dào',
  反间: 'fǎn jiàn',
  离间: 'lí jiàn',
  间或: 'jiàn huò',

  // 9. 【与】 yù / yú & 【遗】 wèi & 【语】 yù & 【食】 sì & 【饮】 yìn & 【为】 wèi & 【行】 háng/xíng
  参与: 'cān yù',
  与闻: 'yù wén',
  可得闻与: 'kě dé wén yú',
  其为仁之本与: 'qí wéi rén zhī běn yú',
  馈遗: 'kuì wèi',
  厚遗: 'hòu wèi',
  赠遗: 'zèng wèi',
  吾语女: 'wú yù rǔ',
  语之曰: 'yù zhī yuē',
  公语之故: 'gōng yù zhī gù',
  具以语沛公: 'jù yǐ yù pèi gōng',
  夏虫不可以语冰: 'xià chóng bù kě yǐ yù bīng',
  不可语于海: 'bù kě yù yú hǎi',
  食马者: 'sì mǎ zhě',
  谨食之: 'jǐn sì zhī',
  饮马: 'yìn mǎ',
  为人谋: 'wèi rén móu',
  古之学者为己: 'gǔ zhī xué zhě wèi jǐ',
  今之学者为人: 'jīn zhī xué zhě wèi rén',
  不足为外人道: 'bù zú wèi wài rén dào',
  王天下: 'wàng tiān xià',
  景行行止: 'jǐng háng xíng zhǐ',
  行伍: 'háng wǔ',
  行阵: 'háng zhèn',
  戎行: 'róng háng',
  太行: 'tài háng',
  知行合一: 'zhī xíng hé yī',
  德行: 'dé xíng',
  品行: 'pǐn xíng',
  言行: 'yán xíng',
  躬行: 'gōng xíng',
  笃行: 'dǔ xíng',

  // 10. 【古地名、古人名、典故高频异读】
  铅山: 'yán shān',
  单于: 'chán yú',
  可汗: 'kè hán',
  龟兹: 'qiū cí',
  吐蕃: 'tǔ bō',
  大宛: 'dà yuān',
  月氏: 'yuè zhī',
  番禺: 'pān yú',
  六安: 'lù ān',
  万俟: 'mò qí',
  郦食其: 'lì yì jī',
  审食其: 'shěn yì jī',
  冒顿: 'mò dú',
  樊於期: 'fán wū jī',
  金日磾: 'jīn mì dī',
  召公: 'shào gōng',
  皋陶: 'gāo yáo',
  句践: 'gōu jiàn',
  勾践: 'gōu jiàn',
  范蠡: 'fàn lǐ',
  澹台: 'tán tái',
  澹泊: 'dàn bó',
  恬澹: 'tián dàn',
  浩浩汤汤: 'hào hào shāng shāng',
  委蛇: 'wēi yí',
  如履薄冰: 'rú lǚ bó bīng',
  妄自菲薄: 'wàng zì fěi bó',
  日薄西山: 'rì bó xī shān',
  义薄云天: 'yì bó yún tiān',
  厚薄: 'hòu bó',
  菲薄: 'fěi bó',
  星宿: 'xīng xiù',
  二十八宿: 'èr shí bā xiù',
  退避三舍: 'tuì bì sān shè',
  押解: 'yā jiè',
  解元: 'jiè yuán',
  解送: 'jiè sòng',
  // 春秋史传人名、异体字与文言「还(huán)」
  蒯瞆: 'kuǎi kuì',
  蒯聩: 'kuǎi kuì',
  昏瞆: 'hūn kuì',
  既还: 'jì huán',
  乃还: 'nǎi huán',
  遂还: 'suì huán',
  复还: 'fù huán',
  而还: 'ér huán',
  以还: 'yǐ huán',
  未还: 'wèi huán',
  不还: 'bù huán',
  生还: 'shēng huán',
  旋还: 'xuán huán',
  还朝: 'huán cháo',
  还师: 'huán shī',
  还乡: 'huán xiāng',
  还家: 'huán jiā',
  还归: 'huán guī',
  往还: 'wǎng huán',
};

/** Standard Modern Chinese polyphone dictionary. */
const MODERN_POLYPHONE_DICT: Record<string, string> = {
  会计: 'kuài jì',
  会计师: 'kuài jì shī',
  财会: 'cái kuài',
  做会计: 'zuò kuài jì',
  高科技行业: 'gāo kē jì háng yè',
  行业: 'háng yè',
  这个行业: 'zhè ge háng yè',
  本行业: 'běn háng yè',
  同行: 'tóng háng',
  银行: 'yín háng',
  行长: 'háng zhǎng',
  行规: 'háng guī',
  行话: 'háng huà',
  行走: 'xíng zǒu',
  行动: 'xíng dòng',
  行为: 'xíng wéi',
  重阳: 'chóng yáng',
  重复: 'chóng fù',
  重新: 'chóng xīn',
  重申: 'chóng shēn',
  重要: 'zhòng yào',
  重心: 'zhòng xīn',
  重量: 'zhòng liàng',
  音乐: 'yīn yuè',
  乐曲: 'yuè qǔ',
  乐队: 'yuè duì',
  乐意: 'lè yì',
  快乐: 'kuài lè',
  便宜: 'pián yi',
  便当: 'biàn dang',
  便利: 'biàn lì',
  方便: 'fāng biàn',
  感觉: 'gǎn jué',
  觉得: 'jué de',
  睡觉: 'shuì jiào',
  差别: 'chā bié',
  出差: 'chū chāi',
  从容: 'cóng róng',
  侍从: 'shì cóng',
  勉强: 'miǎn qiǎng',
  强迫: 'qiǎng pò',
  相称: 'xiāng chèn',
  称职: 'chèn zhí',
  相处: 'xiāng chǔ',
  出处: 'chū chù',
  舍弃: 'shě qì',
  取舍: 'qǔ shě',
  施舍: 'shī shě',
};

const ALL_POLYPHONE_DICT: Record<string, string> = {
  ...MODERN_POLYPHONE_DICT,
  ...CLASSICAL_POLYPHONE_DICT,
};

// Register into pinyin-pro's internal AC-automaton so full-sentence pinyin() gets all Classical & Modern phrases!
customPinyin(ALL_POLYPHONE_DICT);

function indexPhrasesByFirstChar(
  sortedEntries: Array<[string, string]>,
): Map<string, Array<[string, string]>> {
  const map = new Map<string, Array<[string, string]>>();
  for (const [phrase, py] of sortedEntries) {
    if (phrase.length < 2) continue;
    const ch = phrase[0]!;
    let bucket = map.get(ch);
    if (!bucket) {
      bucket = [];
      map.set(ch, bucket);
    }
    bucket.push([phrase, py]);
  }
  return map;
}

const CLASSICAL_PHRASES_SORTED = Object.entries(CLASSICAL_POLYPHONE_DICT).sort(
  (a, b) => b[0].length - a[0].length,
);
const CLASSICAL_BY_FIRST_CHAR = indexPhrasesByFirstChar(CLASSICAL_PHRASES_SORTED);

const MODERN_PHRASES_SORTED = Object.entries(MODERN_POLYPHONE_DICT).sort(
  (a, b) => b[0].length - a[0].length,
);
const MODERN_BY_FIRST_CHAR = indexPhrasesByFirstChar(MODERN_PHRASES_SORTED);

/**
 * Productive Classical Chinese grammatical / morphological disambiguation rules.
 * Catches open-ended Classical collocations not enumerable by a fixed word list
 * (e.g. "漫不省究", "终不省悟", "公少孤", "余少好读书").
 */
interface ClassicalPatternRule {
  regex: RegExp;
  targetChar: string;
  pinyin: string;
}

const CLASSICAL_PATTERN_RULES: ClassicalPatternRule[] = [
  // [副词] + [否定词] + 省 (+ 察看/领悟宾语或补语) -> xǐng
  {
    regex: /[漫置略全懵竟终殊茫漠曾尚犹][不未弗罔莫]省[究察悟觉记事]?/g,
    targetChar: '省',
    pinyin: 'xǐng',
  },
  // [否定词] + 省 + 文言心理/认识宾语 -> xǐng
  {
    regex: /[不未弗罔莫岂]省(?:人事|所谓|所措|其私|其过|其身|何事|其故|其义)/g,
    targetChar: '省',
    pinyin: 'xǐng',
  },
  // 省 + 审察/修养语素 -> xǐng
  {
    regex: /省[察究悟觉视问亲躬己身思克治愆过改戒惕墓括]/g,
    targetChar: '省',
    pinyin: 'xǐng',
  },
  // 文言传记「其/余/予/吾/公/先生 + 少 + 时/也/日/孤/好/学/习/尝/游」-> shào
  {
    regex: /(?:其|余|予|吾|某|公|生|先生|夫子|阳明)少(?:时|也|日|年|孤|好|习|学|尝|游|有)/g,
    targetChar: '少',
    pinyin: 'shào',
  },
  // 文言「还」表返回/归还（既还、乃还、遂还、复还、而还、不还、未还、还朝、还乡等）-> huán
  {
    regex: /[既乃遂复而以未不将方旋欲自皆俱咸悉相往来归返生报偿交退奉壁]还/g,
    targetChar: '还',
    pinyin: 'huán',
  },
  {
    regex: /还[朝归家乡国都邑师军营里宅邸山寺于至自]/g,
    targetChar: '还',
    pinyin: 'huán',
  },
];

/**
 * Common / Rare Han character difficulty metrics based on character stroke/frequency & polyphone risk.
 */
function getZhRank(word: string): number {
  if (!word) return 0;
  // Classical Chinese polyphone / 破读 / 通假 entries get high priority so learners see them at all levels
  if (Object.prototype.hasOwnProperty.call(CLASSICAL_POLYPHONE_DICT, word)) {
    return 25000;
  }
  let maxCodePoint = 0;
  for (const char of word) {
    const code = char.codePointAt(0) ?? 0;
    if (code > maxCodePoint) maxCodePoint = code;
  }
  // 生僻字/拓展区字 (C2 级别: >= 24000)
  if (maxCodePoint > 0x9fff || maxCodePoint < 0x4e00) {
    return 30000;
  }
  if (word.length >= 4) return 20000;
  if (word.length === 3) return 16000;
  if (word.length === 2) return 13000;
  return 9000;
}

const formatZhGloss = (py?: string, gloss?: string): string => {
  const cleanP = py?.trim() ?? '';
  const cleanG = gloss?.trim() ?? '';
  if (cleanP && cleanG) return `${cleanP} · ${cleanG}`;
  return cleanP || cleanG;
};

interface BookAiCache {
  words: Map<string, ZhOverrideEntry>;
  contextual: Array<{ word: string; context: string; pinyin: string; gloss?: string }>;
}

/** Per-book AI override caches keyed by stable `bookHash`, preventing Classical overrides from leaking into Modern books. */
const bookAiCaches = new Map<string, BookAiCache>();

const normalizeBookHash = (bookKey?: string): string =>
  bookKey ? bookKey.split('-')[0] || bookKey : '__default__';

function getBookAiCache(bookKey?: string): BookAiCache {
  const hash = normalizeBookHash(bookKey);
  let cache = bookAiCaches.get(hash);
  if (!cache) {
    cache = { words: new Map(), contextual: [] };
    bookAiCaches.set(hash, cache);
  }
  return cache;
}

/** Load persisted AI overrides for a book into its scoped memory cache so they survive app restarts. */
export function loadPersistedAiOverrides(bookKey?: string): void {
  if (!bookKey || typeof localStorage === 'undefined') return;
  const bookHash = normalizeBookHash(bookKey);
  const cache = getBookAiCache(bookHash);
  try {
    const raw = localStorage.getItem(`${AI_OVERRIDE_STORAGE_PREFIX}${bookHash}`);
    if (!raw) return;
    const list = JSON.parse(raw) as PersistedAiOverride[];
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item?.word || (!item.pinyin && !item.gloss)) continue;
      if (item.context && item.context.includes(item.word) && item.pinyin) {
        const exists = cache.contextual.some(
          (c) => c.word === item.word && c.context === item.context,
        );
        if (!exists) {
          cache.contextual.push({
            word: item.word,
            context: item.context,
            pinyin: item.pinyin,
            gloss: item.gloss,
          });
        }
      } else {
        cache.words.set(item.word, {
          pinyin: item.pinyin,
          gloss: item.gloss,
        });
      }
    }
  } catch {
    // ignore corrupt storage
  }
}

function savePersistedAiOverrides(bookKey: string, additions: PersistedAiOverride[]): void {
  if (!bookKey || !additions.length || typeof localStorage === 'undefined') return;
  const bookHash = normalizeBookHash(bookKey);
  try {
    const key = `${AI_OVERRIDE_STORAGE_PREFIX}${bookHash}`;
    const existingRaw = localStorage.getItem(key);
    const existing: PersistedAiOverride[] = existingRaw ? JSON.parse(existingRaw) : [];
    const merged = Array.isArray(existing) ? [...existing] : [];
    for (const add of additions) {
      const idx = merged.findIndex(
        (m) => m.word === add.word && (m.context ?? '') === (add.context ?? ''),
      );
      if (idx >= 0) merged[idx] = add;
      else merged.push(add);
    }
    localStorage.setItem(key, JSON.stringify(merged));
  } catch {
    // ignore quota errors
  }
}

/**
 * In-memory Chinese GlossSource powered by full-sentence `pinyin-pro` + Classical Chinese
 * philological dictionary & grammatical rules + per-book persisted AI contextual overrides.
 */
export class DynamicZhPinyinSource implements GlossSource {
  #overrides: Map<string, ZhOverrideEntry>;
  #contextualOverrides: Array<{ word: string; context: string; pinyin: string; gloss?: string }>;
  #bookHash: string;

  constructor(overrides?: Map<string, ZhOverrideEntry>, bookKey?: string) {
    this.#overrides = overrides ?? new Map();
    this.#contextualOverrides = [];
    this.#bookHash = normalizeBookHash(bookKey);
    if (bookKey) loadPersistedAiOverrides(bookKey);
  }

  setOverride(word: string, entry: ZhOverrideEntry): void {
    if (entry.context && entry.context.includes(word) && entry.pinyin) {
      this.#contextualOverrides.push({
        word,
        context: entry.context,
        pinyin: entry.pinyin,
        gloss: entry.gloss,
      });
    } else {
      this.#overrides.set(word, entry);
    }
  }

  matchContextual(text: string, rankCutoff: number): GlossOccurrence[] {
    if (!text) return [];
    const covered = new Uint8Array(text.length);
    const matches: GlossOccurrence[] = [];

    const isSpanFree = (start: number, end: number): boolean => {
      for (let i = start; i < end; i++) {
        if (covered[i]) return false;
      }
      return true;
    };
    const markCovered = (start: number, end: number): void => {
      for (let i = start; i < end; i++) covered[i] = 1;
    };

    // 1. Highest priority: context-anchored AI overrides (instance + per-book persisted cache)
    const bookCache = getBookAiCache(this.#bookHash);
    const contextualList = [...this.#contextualOverrides, ...bookCache.contextual].sort(
      (a, b) => b.context.length - a.context.length || b.word.length - a.word.length,
    );
    for (const item of contextualList) {
      if (!item.context || !item.word) continue;
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const ctxIdx = text.indexOf(item.context, searchFrom);
        if (ctxIdx === -1) break;
        const wordRel = item.context.indexOf(item.word);
        if (wordRel !== -1) {
          const start = ctxIdx + wordRel;
          const end = start + item.word.length;
          if (isSpanFree(start, end)) {
            markCovered(start, end);
            matches.push({
              start,
              end,
              word: item.word,
              gloss: formatZhGloss(item.pinyin, item.gloss),
            });
          }
        }
        searchFrom = ctxIdx + Math.max(1, item.context.length);
      }
    }

    // 2. Multi-char AI word overrides without context
    const aiPhrases = new Map<string, ZhOverrideEntry>();
    for (const [w, e] of bookCache.words.entries()) {
      if (w.length >= 2) aiPhrases.set(w, e);
    }
    for (const [w, e] of this.#overrides.entries()) {
      if (w.length >= 2) aiPhrases.set(w, e);
    }
    const sortedAiPhrases = [...aiPhrases.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [word, entry] of sortedAiPhrases) {
      if (!word) continue;
      const gloss = formatZhGloss(
        entry.pinyin ?? pinyin(word, { toneType: 'symbol', type: 'string' }),
        entry.gloss,
      );
      if (!gloss) continue;
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const idx = text.indexOf(word, searchFrom);
        if (idx === -1) break;
        const end = idx + word.length;
        if (isSpanFree(idx, end)) {
          markCovered(idx, end);
          matches.push({ start: idx, end, word, gloss });
        }
        searchFrom = Math.max(end, searchFrom + 1);
      }
    }

    // 3. Classical Chinese polyphone dictionary (single O(N) scan via first-char index)
    if (isDifficult(25000, rankCutoff)) {
      for (let i = 0; i < text.length; i++) {
        if (covered[i]) continue;
        const bucket = CLASSICAL_BY_FIRST_CHAR.get(text[i]!);
        if (!bucket) continue;
        for (const [phrase, py] of bucket) {
          const end = i + phrase.length;
          if (end <= text.length && text.startsWith(phrase, i) && isSpanFree(i, end)) {
            markCovered(i, end);
            matches.push({ start: i, end, word: phrase, gloss: py });
            break;
          }
        }
      }
    }

    // 4. Productive Classical Chinese grammatical pattern rules (for novel collocations)
    for (const rule of CLASSICAL_PATTERN_RULES) {
      rule.regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = rule.regex.exec(text)) !== null) {
        const rel = m[0].indexOf(rule.targetChar);
        if (rel === -1) continue;
        const start = m.index + rel;
        const end = start + rule.targetChar.length;
        if (isSpanFree(start, end)) {
          markCovered(start, end);
          matches.push({
            start,
            end,
            word: rule.targetChar,
            gloss: rule.pinyin,
          });
        }
      }
    }

    // 5. Modern polyphone phrases (single O(N) scan via first-char index)
    for (let i = 0; i < text.length; i++) {
      if (covered[i]) continue;
      const bucket = MODERN_BY_FIRST_CHAR.get(text[i]!);
      if (!bucket) continue;
      for (const [phrase, py] of bucket) {
        if (!isDifficult(getZhRank(phrase), rankCutoff)) continue;
        const end = i + phrase.length;
        if (end <= text.length && text.startsWith(phrase, i) && isSpanFree(i, end)) {
          markCovered(i, end);
          matches.push({ start: i, end, word: phrase, gloss: py });
          break;
        }
      }
    }

    return matches.sort((a, b) => a.start - b.start);
  }

  /**
   * Full-sentence Chinese planner: computes `pinyin(text, { type: 'array' })` across the ENTIRE
   * continuous text first so even single-character tokens sliced by Jieba retain sentence-level
   * polyphone disambiguation, rather than falling back to naive isolated character lookup.
   */
  planChinese(
    text: string,
    opts: {
      rankCutoff: number;
      cutZh?: (text: string) => string[];
      maxOccurrences?: number;
      canRender?: (start: number, end: number) => boolean;
    },
  ): GlossOccurrence[] {
    if (!text) return [];
    const cap = opts.maxOccurrences ?? 0;
    const contextual = this.matchContextual(text, opts.rankCutoff).filter(
      (o) => !opts.canRender || opts.canRender(o.start, o.end),
    );

    // Precompute full-sentence syllable array & UTF-16 -> codepoint index map
    const sentenceSyllables = pinyin(text, { toneType: 'symbol', type: 'array' });
    const utf16ToCp = new Int32Array(text.length + 1);
    let cpIdx = 0;
    for (let u = 0; u < text.length; ) {
      utf16ToCp[u] = cpIdx;
      const code = text.codePointAt(u)!;
      const step = code > 0xffff ? 2 : 1;
      if (step === 2) utf16ToCp[u + 1] = cpIdx;
      u += step;
      cpIdx++;
    }
    utf16ToCp[text.length] = cpIdx;

    // Tokenize text
    const tokens: Array<{ word: string; start: number; end: number }> = [];
    if (opts.cutZh) {
      let cursor = 0;
      for (const seg of opts.cutZh(text)) {
        if (!seg) continue;
        const at = text.indexOf(seg, cursor);
        if (at === -1) continue;
        tokens.push({ word: seg, start: at, end: at + seg.length });
        cursor = at + seg.length;
      }
    } else {
      const re = /[\u3400-\u9fff\uf900-\ufaff]/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        tokens.push({ word: m[0], start: m.index, end: m.index + m[0].length });
      }
    }

    const occurrences: GlossOccurrence[] = [];
    let cIdx = 0;
    for (const t of tokens) {
      while (cIdx < contextual.length && contextual[cIdx]!.end <= t.start) cIdx++;
      if (cIdx < contextual.length && contextual[cIdx]!.start < t.end) continue;
      if (!/[\u3400-\u9fff\uf900-\ufaff]/.test(t.word)) continue;
      if (opts.canRender && !opts.canRender(t.start, t.end)) continue;

      const bookCache = getBookAiCache(this.#bookHash);
      const override = this.#overrides.get(t.word) ?? bookCache.words.get(t.word);
      const rank = override ? 30000 : getZhRank(t.word);
      if (!isDifficult(rank, opts.rankCutoff)) continue;

      let py: string | undefined = override?.pinyin ?? ALL_POLYPHONE_DICT[t.word];
      if (!py) {
        const cpStart = utf16ToCp[t.start]!;
        const cpEnd = utf16ToCp[t.end]!;
        py = sentenceSyllables.slice(cpStart, cpEnd).join(' ').trim();
      }
      const finalGloss = formatZhGloss(py, override?.gloss);
      if (!finalGloss) continue;

      occurrences.push({
        start: t.start,
        end: t.end,
        word: t.word,
        gloss: finalGloss,
      });
      if (cap && contextual.length + occurrences.length >= cap) break;
    }

    const merged = [...contextual, ...occurrences].sort((a, b) => a.start - b.start);
    return cap ? merged.slice(0, cap) : merged;
  }

  lookup(word: string): GlossEntry | null {
    if (!word || !/[\u3400-\u9fff\uf900-\ufaff]/.test(word)) return null;

    const bookCache = getBookAiCache(this.#bookHash);
    const override = this.#overrides.get(word) ?? bookCache.words.get(word);
    const rank = override ? 30000 : getZhRank(word);

    if (override) {
      return {
        rank,
        gloss: override.gloss ?? '',
        pinyin: override.pinyin ?? pinyin(word, { toneType: 'symbol', type: 'string' }),
      };
    }

    const dictPinyin = ALL_POLYPHONE_DICT[word];
    if (dictPinyin) {
      return {
        rank,
        gloss: '',
        pinyin: dictPinyin,
      };
    }

    const py = pinyin(word, { toneType: 'symbol', type: 'string', multiple: false });
    if (!py) return null;

    return {
      rank,
      gloss: '',
      pinyin: py,
    };
  }
}

/** Split long Chinese chapters into ~2800-char chunks at natural sentence/paragraph breaks. */
function splitIntoChunks(text: string, maxChunkSize = 2800, maxChunks = 8): string[] {
  const chunks: string[] = [];
  let offset = 0;
  while (offset < text.length && chunks.length < maxChunks) {
    let end = Math.min(offset + maxChunkSize, text.length);
    if (end < text.length) {
      const slice = text.slice(offset, end);
      const lastBreak = Math.max(
        slice.lastIndexOf('\n'),
        slice.lastIndexOf('。'),
        slice.lastIndexOf('！'),
        slice.lastIndexOf('？'),
      );
      if (lastBreak > maxChunkSize * 0.5) {
        end = offset + lastBreak + 1;
      }
    }
    const chunk = text.slice(offset, end).trim();
    if (chunk) chunks.push(chunk);
    offset = end;
  }
  return chunks;
}

/** Universal chat completion helper supporting both custom streamChat() and Vercel AI SDK getModel(). */
async function callProviderCompletion(
  provider: unknown,
  systemPrompt: string,
  userPrompt: string,
): Promise<string> {
  const p = provider as {
    streamChat?(
      messages: Array<{ role: string; content: string }>,
      systemPrompt: string,
    ): AsyncGenerator<string>;
    getModel?(): LanguageModel;
  };

  if (typeof p?.streamChat === 'function') {
    let out = '';
    for await (const chunk of p.streamChat([{ role: 'user', content: userPrompt }], systemPrompt)) {
      out += chunk;
    }
    return out;
  }

  if (typeof p?.getModel === 'function') {
    const result = streamText({
      model: p.getModel(),
      system: systemPrompt,
      prompt: userPrompt,
      temperature: 0,
    });
    let out = '';
    for await (const chunk of result.textStream) {
      out += chunk;
    }
    return out;
  }

  throw new Error('Configured AI provider does not support chat completion');
}

/**
 * Review section text using the user's configured AI model (supporting all providers)
 * to correct Classical & Modern Chinese polyphones and rare character readings, and persist per book.
 * Returns the number of corrections found.
 */
/**
 * Inline the local engine's ACTUAL current pinyin right next to each Chinese token (`词[pinyin]`)
 * so the AI can truly audit and catch real mistakes (e.g. `瞆[guì]`, `还[hái]`) instead of guessing blindly.
 */
function annotateChunkWithCurrentPinyin(chunk: string, source: DynamicZhPinyinSource): string {
  const occs = source.planChinese(chunk, { rankCutoff: 0 });
  if (!occs.length) return chunk;
  let out = '';
  let cursor = 0;
  for (const occ of occs) {
    if (occ.start < cursor) continue;
    if (occ.start > cursor) out += chunk.slice(cursor, occ.start);
    out += `${chunk.slice(occ.start, occ.end)}[${occ.gloss}]`;
    cursor = occ.end;
  }
  if (cursor < chunk.length) out += chunk.slice(cursor);
  return out;
}

/**
 * Review section text using the user's configured AI model (supporting all providers)
 * by showing the model the ACTUAL current pinyin annotations (`词[pinyin]`) for diff-based proofreading,
 * and persist verified corrections per book. Returns the number of corrections found.
 */
export async function correctSectionWithAI(
  text: string,
  source: DynamicZhPinyinSource,
  getAIProviderFn?: () => unknown,
  opts?: {
    bookKey?: string;
    onChunkProgress?: (current: number, total: number) => void;
    onCorrections?: (items: Array<{ word: string; context?: string; gloss: string }>) => void;
  },
): Promise<number> {
  const cleanText = text?.trim() ?? '';
  if (!cleanText || !getAIProviderFn) return 0;

  const provider = getAIProviderFn();
  if (!provider) throw new Error('AI provider not initialized');

  if (opts?.bookKey) loadPersistedAiOverrides(opts.bookKey);
  const bookCache = getBookAiCache(opts?.bookKey);
  for (const [word, entry] of bookCache.words.entries()) {
    source.setOverride(word, entry);
  }

  const systemPrompt =
    '你是教育部《普通话异读词审音表》《现代汉语词典》（第7版）与商务印书馆《古汉语常用字字典》（第5版）的权威现代及古代汉语审音专家。你的任务是逐字核对下面文本中方括号 `[...]` 里已标出的实际拼音，只挑出标错的地方并给出正确拼音。只输出合法的纯 JSON 数组，严禁输出任何多余说明或 Markdown 代码块。';

  // Smaller chunks (~1400 chars) give the LLM sharper attention so it doesn't skim over subtle polyphone errors
  const chunks = splitIntoChunks(cleanText, 1400, 12);
  let totalCorrected = 0;
  const persistedAdditions: PersistedAiOverride[] = [];
  const formattedPatches: Array<{ word: string; context?: string; gloss: string }> = [];

  for (let i = 0; i < chunks.length; i++) {
    opts?.onChunkProgress?.(i + 1, chunks.length);
    const chunk = chunks[i]!;
    const annotatedChunk = annotateChunkWithCurrentPinyin(chunk, source);
    const prompt = `下面方括号 \`[...]\` 中是本地拼音引擎**实际标出的当前读音**。请你逐句核对每一个 \`[...]\` 里的拼音是否符合上下文语义：

核对规则：
1. **先看体裁**：现代白话文严格遵循《现代汉语词典》（第7版）现行统读规范，**严禁把现代白话里的普通词改成古音**；文言文/古籍/引述古文遵循《古汉语常用字字典》（第5版）。
2. **重点捉虫**（检查 \`[...]\` 里是否标错）：
   - 异体字/生僻人名/地名（如「蒯瞆」应读 kuǎi kuì 而非 guì；「单 Shàn」「解 Xiè」「六安 Lù ān」「铅山 Yán shān」「会稽 Kuài jī」）；
   - 上下文多音字（如文言「既还/乃还/而还」表返回应读 huán 而非副词 hái；「省」表反省审察读 xǐng；「少」表年少读 shào；现代「便宜/地道/大夫/行/长/重/乐/着」）；
   - 文言破读与通假字（「孝弟 tì」「句读 dòu」「好/恶 hào/wù/wū」「一暴十寒 pù」「不亦说乎 yuè」等）。
3. **只输出真正标错的词**：如果 \`[...]\` 里的拼音已经正确，绝对不要输出！

输出格式（纯 JSON 数组）：
- \`word\`：被标错的词或单字（纯汉字，不要带方括号或拼音）；
- \`context\`：原文中（不含方括号和拼音）包含该 \`word\` 的 4~10 字原句片段，用于精准定位；
- \`pinyin\`：与 \`word\` 汉字数严格一一对应的带声调符号小写拼音，字间单空格分隔；
- \`gloss\`：简明释义（2~6 字，可选）。

示例：
[{"word": "蒯瞆", "context": "蒯瞆既还", "pinyin": "kuǎi kuì", "gloss": "卫庄公名"}, {"word": "还", "context": "蒯瞆既还", "pinyin": "huán", "gloss": "返回"}]
若本段所有 \`[...]\` 注音均正确无误，返回 []。

待逐字核对的当前注音文本：
"""
${annotatedChunk}
"""`;

    const outputText = await callProviderCompletion(provider, systemPrompt, prompt);
    const jsonMatch = outputText.match(/\[[\s\S]*\]/);
    if (!jsonMatch) continue;

    let items: unknown;
    try {
      items = JSON.parse(jsonMatch[0]);
    } catch {
      continue;
    }
    if (!Array.isArray(items)) continue;

    for (const raw of items) {
      const item = raw as { word?: string; context?: string; pinyin?: string; gloss?: string };
      const word = item?.word?.trim();
      const py = item?.pinyin?.trim();
      const gloss = item?.gloss?.trim();
      const context = item?.context?.trim();
      if (!word || (!py && !gloss)) continue;
      // Validate syllable count matches Han character count to reject LLM hallucinations
      if (py && py.split(/\s+/).filter(Boolean).length !== Array.from(word).length) continue;

      const entry: ZhOverrideEntry = { pinyin: py, gloss, context };
      if (context && context.includes(word) && py) {
        const exists = bookCache.contextual.some((c) => c.word === word && c.context === context);
        if (!exists) {
          bookCache.contextual.push({ word, context, pinyin: py, gloss });
        }
      } else {
        bookCache.words.set(word, entry);
      }
      source.setOverride(word, entry);
      persistedAdditions.push({ word, pinyin: py, gloss, context });
      const formatted = formatZhGloss(
        py ?? pinyin(word, { toneType: 'symbol', type: 'string' }),
        gloss,
      );
      if (formatted) {
        formattedPatches.push({ word, context, gloss: formatted });
      }
      totalCorrected++;
    }
  }

  if (opts?.bookKey && persistedAdditions.length > 0) {
    savePersistedAiOverrides(opts.bookKey, persistedAdditions);
  }
  if (formattedPatches.length > 0) {
    opts?.onCorrections?.(formattedPatches);
  }

  return totalCorrected;
}
